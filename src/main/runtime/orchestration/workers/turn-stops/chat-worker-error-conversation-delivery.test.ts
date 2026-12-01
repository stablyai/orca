import { afterEach, expect, it, vi } from 'vitest'
import type { ExternalConversationLink } from '../../../../../shared/connectors/external-conversation-link'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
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
import {
  ConversationWorkers,
  conversationWorkerActivities
} from '../../../../external-conversations/external-conversation-workers'
import { readConnectorWorkerCandidates } from '../../db/connector-workers/connector-worker-candidates'
import type { DispatchCreatorTurnSource } from '../../db/dispatch-depth'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { resolveDispatchCreator } from '../../../rpc/methods/orchestration/runs/dispatch-creator'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createQueuedMessageTestRig } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'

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
  db?.close()
  db = undefined
})

/** The one escalation Orca sends when the worker's turn errors, as the bot chat bound to `link` reads it. */
async function workerErrorMail(
  link: ExternalConversationLink,
  creator: OrcaSessionId,
  turnSource?: DispatchCreatorTurnSource,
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

it('keeps a Run report’s follow-on workers routed to Slack without enrolling an idle poll', async () => {
  const { opener, answersThere, database, runId } = await workerErrorMail(
    THREAD,
    BOT,
    'connector-inherited',
    true
  )
  expect(answersThere).toBe(true)
  const runtime = new OrcaRuntimeService()
  const seam = new ExternalConversationSeam({
    store: links,
    receipts: new DeliveryReceipts(() => database),
    onWorkspaceRemoved: () => () => {},
    readHookRow: () => null,
    onAgentPaneChange: () => () => {}
  })
  vi.spyOn(runtime, 'getExternalConversationSeam').mockReturnValue(seam)
  const rig = await createQueuedMessageTestRig({ sessionId: BOT, agent: 'claude' })
  setStructuredAgentSessionHost(rig.host)
  const currentWork = vi.spyOn(rig.host, 'currentWork')
  const linked = { link: THREAD, workspace: { worktreeId: 'wt', sshHostId: null } }
  const setTimer = vi.fn(() => ({ cancel: () => {} }))
  const workers = new ConversationWorkers({
    setTimer,
    now: () => 10,
    linkedFor: () => linked,
    emit: () => {},
    workerActivities: (watching) =>
      conversationWorkerActivities(
        {
          workers: {
            read: async (ids) => {
              const { candidates } = readConnectorWorkerCandidates(database, ids, 10)
              return new Map([
                [
                  BOT,
                  candidates.map(() => ({
                    state: 'working' as const,
                    activity: 'waiting' as const
                  }))
                ]
              ])
            }
          }
        },
        watching
      )
  })
  const address = formatOrcaSessionAddress(BOT)
  const caller = {
    address,
    orcaSessionId: BOT,
    sessionId: BOT,
    workspaceId: 'wt',
    terminalHandle: null,
    paneKey: null
  }
  const entered = Promise.withResolvers<void>()
  rig.dispatch.mockImplementationOnce(async () => {
    try {
      const { journal, child } = rig.host.collaboratorsForTests().sessions.get(BOT)!
      const before = journal.cursor().sequence
      expect(rig.host.publishedWork(BOT)?.activeTurnOpener).toBeFalsy()
      const create = (suffix: string) => {
        const reads = currentWork.mock.calls.length
        const creator = resolveDispatchCreator(runtime, address, caller)
        expect(currentWork.mock.calls).toHaveLength(reads)
        const { dispatch } = database.createStartingWorkerDispatch({
          taskSpec: 'Continue the repair',
          taskRunId: runId,
          creator,
          maxDepth: 3,
          startOptions: {}
        })
        expect(dispatch.creator_turn_source).toBe('connector-inherited')
        database.prepareStartingWorkerAuthority({
          dispatchId: dispatch.id,
          handle: `term_follow_on_${suffix}`,
          paneKey: `pane-follow-on-${suffix}`,
          processIncarnation: `follow-on-${suffix}`,
          hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
          worktreeId: 'wt',
          setupState: 'not_applicable',
          effects: [],
          terminalOwnership: 'created'
        })
        database.markWorkerDispatchReady(dispatch.id)
      }
      create('early')
      await journal.appendItem(
        { provider: 'orca', clientMessageId: 'output' },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Still working' }] },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE, fence: child!.fence }
      )
      expect(journal.cursor().sequence).toBeGreaterThan(before)
      create('after-append')
      entered.resolve()
    } catch (error) {
      entered.reject(error)
    }
    return { state: 'admitted' }
  })
  try {
    const offered = rig.send('Worker failed', undefined, { internal: true, from: opener.from })
    await Promise.all([
      entered.promise,
      expect(offered.result).resolves.toMatchObject({ ok: true })
    ])
    await workers.check(THREAD.paneKey, 'turn-ended')
    expect(setTimer).not.toHaveBeenCalled()
  } finally {
    workers.clear()
    seam.dispose('connectors_disabled')
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  }
})
