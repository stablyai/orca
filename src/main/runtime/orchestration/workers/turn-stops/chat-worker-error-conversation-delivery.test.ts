import { afterEach, expect, it, vi } from 'vitest'
import type { ExternalConversationLink } from '../../../../../shared/connectors/external-conversation-link'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { ChatTurns } from '../../../../external-conversations/external-conversation-chat-turns'
import type { ConversationEvent } from '../../../../external-conversations/external-conversation-events'
import { chatMailPlace } from '../../../../external-conversations/external-conversation-links'
import type { ExternalConversationLinkStore } from '../../../../external-conversations/external-conversation-link-index'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import { structuredMailMessage } from '../../mailbox/structured-mail/structured-mail-source'
import { escalateChatWorkerError } from './chat-worker-error-escalation'
import { ExternalConversationSeam } from '../../../../external-conversations/external-conversation-seam'
import { DeliveryReceipts } from '../../../../external-conversations/external-conversation-delivery-receipts'
import { readConnectorWorkerCandidates } from '../../db/connector-workers/connector-worker-candidates'
import { OrcaRuntimeService } from '../../../orca-runtime'
import {
  resolveDispatchCreator,
  workerDispatchCreator
} from '../../../rpc/methods/orchestration/runs/dispatch-creator'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { StructuredAgentSessionJournalProjections } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-status-journal-projection'
import type { SqlAgentSessionJournal } from '../../../../native-chat/agent-session-journal/journal-sql-store'
import {
  copyJournalCurrentWorkAuthority,
  type JournalWorkAuthority
} from '../../../../native-chat/agent-session-journal/journal-observer-read'
import type { JournalSqlWorkResult } from '../../../../native-chat/agent-session-journal/journal-work-read'

// A request-linked worker errors without reporting: the bot's reopened turn answers where it was asked.

const BOT = testOrcaSessionId('8d2e4f60-1a3b-4c5d-9e7f-0a1b2c3d4e5f')
const OTHER_BOT = testOrcaSessionId('5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e')
const WORKER = testOrcaSessionId('3c1f7a2e-9b4d-4e6a-8f20-6d5b1c9e7a41')
const THREAD: ExternalConversationLink = {
  source: 'slack',
  externalId: 'T0TEAM:C0CHANNEL:1.0:U0BOT',
  sessionId: BOT,
  agent: 'claude',
  paneKey: 'pane-thread',
  bot: { kind: 'bot', botId: 'bot-1' },
  place: '#eng',
  createdAt: 0
}
const DM: ExternalConversationLink = {
  source: 'slack',
  externalId: 'T0TEAM:D0OWNER:D0OWNER:U0BOT',
  sessionId: 'bot-dm-chat',
  agent: 'claude',
  paneKey: 'pane-dm',
  bot: { kind: 'bot', botId: 'bot-1' },
  opener: { role: 'owner', dm: true },
  createdAt: 0
}
const WORKSPACE = { externalConversations: [THREAD, DM] }
const links: ExternalConversationLinkStore = {
  getWorktreeMeta: (id) => (id === 'wt' ? WORKSPACE : undefined),
  setWorktreeMeta: () => {},
  getRepos: () => [],
  getAllWorktreeMeta: () => ({ wt: WORKSPACE })
}
const FINAL = 'The worker failed, so I retried it; I will post the fix here.'

let db: OrchestrationDb | undefined
afterEach(() => {
  setStructuredAgentSessionHost(null)
  db?.close()
  db = undefined
})

/** The one escalation Orca sends when the worker's turn errors, as the bot chat bound to `link` reads it. */
async function workerErrorMail(
  link: ExternalConversationLink,
  creator: OrcaSessionId,
  turnSource?: 'connector' | 'connector-inherited',
  settledBeforeDelivery = false
) {
  const database = new OrchestrationDb(':memory:')
  db = database
  // A bot chat coordinates as its Orca session, as a chat caller's Dispatch records it.
  const run = database.createRun({
    objective: 'answer the thread',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: BOT
  })
  const task = database.createTask({ runId: run.id, spec: 'fix the build' })
  const dispatch = database.createDispatchContext({
    taskId: task.id,
    assigneeHandle: formatOrcaSessionAddress(WORKER),
    creator: { kind: 'session', orcaSessionId: creator, ...(turnSource ? { turnSource } : {}) },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  const deps = { getDb: () => database, notify: () => {}, isWaitingForMail: () => false }
  const failure = {
    sessionId: WORKER,
    agent: 'claude',
    kind: 'turn' as const,
    id: 'turn-1',
    outcome: 'failure' as const,
    read: async () => undefined
  }
  await escalateChatWorkerError(failure, deps)
  // The same failure seen again is the same report.
  await escalateChatWorkerError(failure, deps)
  const mail = database.db
    .prepare('SELECT id FROM messages WHERE to_handle = ?')
    .all(`run:${run.id}`)
  expect(mail).toHaveLength(1)
  const message = database.getMessageById(String(mail[0]!.id))!
  expect(message.type).toBe('escalation')
  if (settledBeforeDelivery) {
    // Delivery can be held past settlement: only the report's own record still names its worker.
    database.failDispatch(dispatch.id, 'worker errored')
  }
  let answersThere: boolean | undefined
  const { body } = structuredMailMessage({
    db: database,
    mailboxHandle: `run:${run.id}`,
    dispatchId: null,
    message,
    cliCommand: 'orca',
    senderSnapshot: () => ({ name: 'worker', agent: null }),
    followUp: undefined,
    sessionId: link.sessionId,
    conversationPlace: (from) => {
      const place = chatMailPlace(links, link.sessionId, from)
      answersThere = place?.answersThere
      return place
    }
  })
  return { opener: body, answersThere, database, runId: run.id }
}

/** The bot's turn that mail opened ends with FINAL; what its conversation's turn end carries. */
async function endTurn(link: ExternalConversationLink, opener: AgentJournalMessageItem) {
  const events: ConversationEvent[] = []
  const chats = new ChatTurns({
    setTimer: () => ({ cancel: () => {} }),
    now: () => 10,
    workerActivities: async () => null,
    linkedFor: () => ({ link, workspace: { worktreeId: 'wt', sshHostId: null } }),
    emit: (event) => events.push(event),
    readHookRow: () => null,
    pendingPrompt: () => null,
    // Mail opened it in Orca; nothing in the conversation did.
    chatTurnOrigin: () => 'local',
    chatTurnDelivered: () => false,
    chatTurnDelivery: () => undefined,
    chatTurnWaiting: () => false,
    runningTurnReported: () => false,
    workLinks: async () => [],
    promptsAudience: () => true,
    turnOpener: () => null,
    keepAdoptedTurn: () => {}
  })
  chats.news({
    kind: 'turn-ended',
    sessionId: link.sessionId,
    outcome: 'success',
    readTurn: async () => ({
      lastAssistantMessage: FINAL,
      opener: { itemId: 'mail', revision: 0, sequence: 3, observedAt: 3, body: opener },
      stamps: []
    }),
    at: 10
  })
  await expect.poll(() => events.length).toBe(1)
  return events[0]
}

it.each([
  ['Slack thread', THREAD, false],
  ['dedicated Slack DM', DM, false],
  ['Slack thread, after its Dispatch settled', THREAD, true]
])(
  "a connector-started worker's error report sends the bot's final words to its %s",
  async (_, link, settled) => {
    const { opener, answersThere } = await workerErrorMail(link, BOT, 'connector', settled)
    expect(answersThere).toBe(true)
    expect(await endTurn(link, opener)).toMatchObject({
      kind: 'turn-ended',
      origin: 'delivery',
      lastAssistantMessage: FINAL
    })
  }
)

it.each([
  // Started from an Orca-only chat: no conversation asked for it.
  ['an Orca-started worker', BOT, undefined],
  // Another coordinator started it: the Run's coordinator can't prove the worker is its own.
  ["another coordinator's worker", OTHER_BOT, 'connector' as const]
])("keeps the bot's final words in Orca after %s errors", async (_, creator, turnSource) => {
  const { opener, answersThere } = await workerErrorMail(THREAD, creator, turnSource)
  expect(answersThere).toBe(false)
  const end = await endTurn(THREAD, opener)
  expect(end).toMatchObject({ kind: 'turn-ended', origin: 'local' })
  expect(end).not.toHaveProperty('lastAssistantMessage')
})

it('keeps the route of an inherited Run report on a new worker without polling it', async () => {
  const { opener, database, runId } = await workerErrorMail(
    THREAD,
    BOT,
    'connector-inherited',
    true
  )
  const runtime = new OrcaRuntimeService()
  const seam = new ExternalConversationSeam({
    store: links,
    receipts: new DeliveryReceipts(() => database),
    onWorkspaceRemoved: () => () => {},
    readHookRow: () => null,
    onAgentPaneChange: () => () => {}
  })
  vi.spyOn(runtime, 'getExternalConversationSeam').mockReturnValue(seam)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The caller reads only its validated opener from this host fixture.
  const host = {
    publishedWork: () => ({ activeTurnOpener: { body: opener } })
  } as unknown as StructuredAgentSessionHost
  setStructuredAgentSessionHost(host)

  const { dispatch } = database.createStartingWorkerDispatch({
    taskSpec: 'Continue the repair',
    taskRunId: runId,
    creator: resolveDispatchCreator(runtime, formatOrcaSessionAddress(BOT), caller),
    maxDepth: 3,
    startOptions: {}
  })
  database.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: 'term_follow_on',
    paneKey: 'pane-follow-on',
    processIncarnation: 'follow-on',
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    worktreeId: 'wt',
    setupState: 'not_applicable',
    effects: [],
    terminalOwnership: 'created'
  })
  database.markWorkerDispatchReady(dispatch.id)
  expect(dispatch.creator_turn_source).toBe('connector-inherited')
  expect(readConnectorWorkerCandidates(database, [BOT], 10).candidates).toEqual([])
})

const caller = {
  address: formatOrcaSessionAddress(BOT),
  terminalHandle: null,
  paneKey: null,
  orcaSessionId: BOT,
  sessionId: BOT,
  workspaceId: 'wt'
}

it('starts follow-ups and retries without journal requests and refuses stale automatic provenance', async () => {
  const projections = new StructuredAgentSessionJournalProjections()
  let cursor = { epoch: 'test', sequence: 1 }
  const authority: JournalWorkAuthority = {
    handle: 'test',
    record: null,
    openedThrough: cursor,
    reopenFloor: null,
    handingOver: [],
    continuingUnadmitted: [],
    finalizing: [],
    operationalRevision: 0,
    stopRevision: 0,
    stop: null
  }
  const sql = vi.fn(async (): Promise<JournalSqlWorkResult> => ({
    cursor,
    physicalCursor: cursor,
    authority: copyJournalCurrentWorkAuthority(authority),
    result: {
      kind: 'state',
      state: {
        activeTurnOpener: {
          itemId: 'automation',
          revision: 1,
          sequence: 1,
          observedAt: 1,
          body: { kind: 'message', role: 'user', blocks: [], origin: 'automation-run' }
        },
        activeTurn: null,
        latestTurn: null,
        liveFence: 1,
        allowsObservation: true,
        working: true,
        commandAdmission: { promptPending: false, owesSend: false, handoverOwesSend: false },
        owesAnySend: false,
        owedEnteredSubmissions: [],
        owedSendingSubmissions: [],
        actionablePrompts: [],
        restatedSubmissions: [],
        viewKey: '',
        workViewKey: ''
      }
    }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The projection validates this cursor and authority and uses only the work reader.
  const journal = {
    isClosed: false,
    cursor: () => cursor,
    physicalCursor: () => cursor,
    openingCursor: () => authority.openedThrough,
    observationHandle: () => authority.handle,
    reads: { work: sql }
  } as unknown as SqlAgentSessionJournal
  const capture = () => ({ authority, contextId: null })
  const published = await projections.readWorkSql(journal, capture)
  sql.mockClear()
  const currentWork = vi.fn(() => projections.readWorkSql(journal, capture))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The host fixture installs only the work readers the dispatch path can call.
  const host = {
    publishedWork: (_id: string, current?: true) => {
      const answer = current ? projections.currentWorkSql(journal, capture()) : published
      const result = answer?.result
      return result?.kind === 'state' ? result.state : undefined
    },
    currentWork
  } as unknown as StructuredAgentSessionHost
  setStructuredAgentSessionHost(host)
  const runtime = new OrcaRuntimeService()
  const from = caller.address
  expect(workerDispatchCreator(runtime, { from }, caller, true)).not.toHaveProperty('turnSource')
  expect(workerDispatchCreator(runtime, { from, retryOf: 'retry' }, caller)).not.toHaveProperty(
    'turnSource'
  )
  cursor = { ...cursor, sequence: 2 }
  expect(workerDispatchCreator(runtime, { from }, caller, true)).toMatchObject({
    turnSource: 'orca'
  })
  expect(workerDispatchCreator(runtime, { from, retryOf: 'retry' }, caller)).toMatchObject({
    turnSource: 'orca'
  })
  expect(currentWork).not.toHaveBeenCalled()
  expect(sql).not.toHaveBeenCalled()
})
