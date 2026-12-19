import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import Database from '../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainItem } from '../native-chat/agent-session-journal/journal-domain-item'
import { readJournalDomainPromptItem } from '../native-chat/agent-session-journal/journal-domain-send-and-prompt-reads'
import { journalDomainNewestTurn } from '../native-chat/agent-session-journal/journal-domain-input-populations'
import { readJournalDomainItems } from '../native-chat/agent-session-journal/journal-sql-item-reads'
import { JournalSqlStatusContext } from '../native-chat/agent-session-journal/journal-sql-status-context'
import { JournalSqlScope } from '../native-chat/agent-session-journal/journal-sql-scope'
import { readJournalDomainTurnAttribution } from '../native-chat/agent-session-journal/journal-domain-turn-attribution'
import { readJournalDomainOperationWindow } from '../native-chat/agent-session-journal/journal-domain-operation-window'
import { AgentSessionJournalError } from '../native-chat/agent-session-journal/writing/journal-write-guards'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionObservedWork } from '../native-chat/agent-session-wire/observations/structured-agent-session-observed-work'
import type { StructuredAgentSessionRequestFailure } from '../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { settleBotRequestFailure } from '../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import { codexTurnLifecycleIdentity } from '../codex/structured/journal/codex-structured-journal-translation-turns'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  agentSessionFailureFact,
  type AgentSessionFailureKind
} from '../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../shared/agent-session/failures/agent-session-failure-words'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from './bot.test-fixture'
import { sideChatFailureAlertId } from './bot-side-chat-failure-alert'
import { OrchestrationStructuredMailboxPointerDelivery } from '../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import { orchestrationMailNotice } from '../../shared/agent-session/journal/agent-session-message-source'

const HOME = testOrcaSessionId('00000000-0000-4000-8000-000000000001')
const TEAMMATE_HOME = testOrcaSessionId('00000000-0000-4000-8000-000000000005')
const SIDE = testOrcaSessionId('00000000-0000-4000-8000-000000000002')
const AUTO_CHAT = testOrcaSessionId('00000000-0000-4000-8000-000000000003')
const GROUP_MEMBER = testOrcaSessionId('bot-group-member-00000004')
const FOLDER = 'folder-bot-1'
const WORKSPACE = folderWorkspaceKey(FOLDER)

type ObservedWork = Pick<
  StructuredAgentSessionObservedWork,
  'working' | 'activeTurn' | 'publishedLatestTurn'
>

let dir = ''
let journalDb: Database
let db: OrchestrationDb
let now = 1_800_000_000_000
let woke: { to: string; type: string }[] = []
let usageLimitContinue: { state: 'scheduled' } | undefined
let currentWorkRunning = false
let closeWorkOnCall = 0
let scheduleContinueOnWorkCall = 0
let currentWorkCalls = 0
let lookAroundSession: string | null = null
let journalClosed = false

function record(sessionId: string, conversationName?: string) {
  return {
    sessionId,
    provider: 'codex' as const,
    location: { workspaceId: WORKSPACE },
    currentFence: 1,
    ...(conversationName ? { conversationName } : {})
  }
}

function inJournalTx<T>(run: () => T): T {
  journalDb.exec('BEGIN IMMEDIATE')
  try {
    const value = run()
    journalDb.exec('COMMIT')
    return value
  } catch (error) {
    journalDb.exec('ROLLBACK')
    throw error
  }
}

function writePrompt(sessionId: string, clientMessageId: string, body: AgentJournalMessageItem) {
  inJournalTx(() =>
    applyJournalDomainItem(
      journalDb,
      { sessionId, epoch: 'epoch' },
      {
        kind: 'item',
        identity: { provider: 'orca', clientMessageId },
        body,
        options: { turnScope: { kind: 'thread' }, fence: 1 }
      },
      now++
    )
  )
  return agentJournalSubmissionKey(clientMessageId)
}

function writeTurn(
  sessionId: string,
  turnId: string,
  state: 'running' | 'completed' | 'interrupted',
  outcome?: 'success' | 'failure'
): string {
  const identity = codexTurnLifecycleIdentity(sessionId, turnId)
  inJournalTx(() =>
    applyJournalDomainItem(
      journalDb,
      { sessionId, epoch: 'epoch' },
      {
        kind: 'item',
        identity,
        body: { kind: 'turn', turnId, state, ...(outcome ? { outcome } : {}) },
        options: { turnScope: { kind: 'thread' }, fence: 1 }
      },
      now++
    )
  )
  return agentJournalItemKey(identity)
}

function writeClear(sessionId: string, id: string): void {
  inJournalTx(() =>
    applyJournalDomainItem(
      journalDb,
      { sessionId, epoch: 'epoch' },
      {
        kind: 'item',
        identity: { provider: 'orca', clientMessageId: id },
        body: {
          kind: 'status',
          tone: 'info',
          text: 'Context cleared',
          contextClear: { operationId: id, afterFence: 1, clearedAt: now }
        },
        options: { turnScope: { kind: 'thread' }, fence: 1 }
      },
      now++
    )
  )
}

function latestBoundaryTurn(sessionId: string) {
  const scope = new JournalSqlScope(journalDb, sessionId, 'epoch')
  const row = journalDb
    .prepare(
      `SELECT item_id, payload_json FROM journal_items
       WHERE session_id = ? AND epoch = 'epoch' AND hidden = 0 AND turn_marker = 1
       ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1`
    )
    .get(sessionId)
  if (!row) {
    return null
  }
  const item = scope.decode<AgentJournalRenderItem>(row.payload_json)
  const turn = readAgentJournalTurn(item.body)
  return turn ? { itemId: String(row.item_id), observedAt: item.observedAt, turn } : null
}

function failedTurn(
  sessionId: string,
  itemId: string,
  options: {
    outcome?: 'failure' | 'interruption'
    death?: StructuredAgentSessionRequestFailure['death']
    errorText?: string
    errorKind?: AgentSessionFailureKind
  } = {}
): StructuredAgentSessionRequestFailure {
  const errorText =
    options.errorText ?? 'Provider returned 500 (Authorization: Bearer secret-token-12345)'
  const snapshot: AgentJournalSnapshot = {
    sessionId,
    cursor: { epoch: 'epoch', sequence: 1 },
    items: [
      {
        itemId,
        revision: 1,
        sequence: 1,
        observedAt: 1_800_000_000_000,
        body: { kind: 'turn', turnId: itemId, state: 'completed', outcome: 'failure' }
      },
      {
        itemId: `${itemId}:err`,
        revision: 1,
        sequence: 2,
        observedAt: 1_800_000_000_000,
        turnScope: { kind: 'turn', turnItemId: itemId },
        body: options.errorKind
          ? {
              kind: 'status',
              tone: 'error',
              ...agentSessionFailureWords(agentSessionFailureFact(options.errorKind), {
                surface: 'row'
              })
            }
          : { kind: 'status', tone: 'error', text: errorText }
      }
    ],
    submissions: []
  }
  return {
    sessionId,
    agent: 'codex',
    kind: 'turn',
    id: itemId,
    outcome: options.outcome ?? 'failure',
    ...(options.death ? { death: options.death } : {}),
    read: async () => (options.death ? undefined : snapshot)
  }
}

function refusedSendFailure(
  sessionId: string,
  clientMessageId: string
): StructuredAgentSessionRequestFailure {
  const itemId = agentJournalSubmissionKey(clientMessageId)
  const snapshot: AgentJournalSnapshot = {
    sessionId,
    cursor: { epoch: 'epoch', sequence: 1 },
    items: [],
    submissions: [
      {
        clientMessageId,
        payloadFingerprint: 'fp-refused',
        providerItemId: null,
        fence: 1,
        submittedAt: 1_800_000_000_000,
        resolvedAt: 1_800_000_000_001,
        dispatchState: 'rejected',
        handedOverAt: 1_800_000_000_000,
        reason: 'Context window is full',
        rejection: agentSessionFailureFact('contextFull')
      }
    ]
  }
  return {
    sessionId,
    agent: 'codex',
    kind: 'refused-send',
    id: itemId,
    outcome: 'failure',
    read: async () => snapshot
  }
}

function runtime(options?: { botList?: () => ReturnType<typeof makeTestBot>[] }) {
  const bot = makeTestBot({
    id: 'bot-1',
    name: 'Bot',
    agent: 'codex',
    folderWorkspaceId: FOLDER,
    chatSessionId: HOME
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only members read on this path.
  return {
    bots: { list: options?.botList ?? (() => [bot]), setHome: async () => bot },
    getOrchestrationDb: () => db,
    getExistingOrchestrationDb: () => db,
    ensureStructuredAgentSessionHost: async () => {},
    notifyMessageArrived: (to: string, type: string) => woke.push({ to, type }),
    lookAround: {
      botOfLook: (id: string) => (id === lookAroundSession ? bot.id : null),
      botOfTidyUp: () => null
    },
    listAutomationRuns: () => [],
    showAutomation: (id: string) => {
      if (id === 'auto-chat') {
        return { id, bot: { botId: bot.id, runsIn: 'chat' as const } }
      }
      if (id === 'auto-new') {
        return { id, bot: { botId: bot.id, runsIn: 'new' as const } }
      }
      throw new Error(`unexpected showAutomation(${id})`)
    }
  } as never
}

function homeMail() {
  return db.db
    .prepare(
      'SELECT id, from_handle, to_handle, type, priority, subject, body FROM messages WHERE to_handle = ? ORDER BY sequence'
    )
    .all(`orca_session_id:${HOME}`)
    .map((row) => ({
      id: String(row.id),
      from_handle: String(row.from_handle),
      to_handle: String(row.to_handle),
      type: String(row.type),
      priority: String(row.priority),
      subject: String(row.subject),
      body: String(row.body)
    }))
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-side-chat-failure-'))
  journalDb = new Database(join(dir, 'journal.sqlite'))
  migrateJournalDomainSchema(journalDb)
  ensureAgentSessionAttachmentClaimTables(journalDb)
  for (const sessionId of [HOME, SIDE, AUTO_CHAT, GROUP_MEMBER]) {
    journalDb
      .prepare(
        `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
         VALUES(?, ?, 'epoch', 0, 1)`
      )
      .run(sessionId, WORKSPACE)
  }
  db = new OrchestrationDb(join(dir, 'orchestration.db'))
  now = 1_800_000_000_000
  woke = []
  usageLimitContinue = undefined
  currentWorkRunning = false
  closeWorkOnCall = 0
  scheduleContinueOnWorkCall = 0
  currentWorkCalls = 0
  lookAroundSession = null
  journalClosed = false

  const records = [
    record(HOME, 'Home'),
    record(TEAMMATE_HOME, 'Teammate Home'),
    record(SIDE, 'Slack thread: deploy check'),
    record(AUTO_CHAT, 'Nightly audit'),
    record(GROUP_MEMBER, 'Engineering room')
  ]
  const readsFor = (sessionId: string) => {
    const scope = () => new JournalSqlScope(journalDb, sessionId, 'epoch')
    const guard = () => {
      if (journalClosed) {
        throw new AgentSessionJournalError('journal_closed', 'closed')
      }
    }
    return {
      item: async (itemId: string) => {
        guard()
        return new JournalSqlStatusContext(scope()).displayed(itemId)
      },
      contextFloor: async () => {
        guard()
        const res = readJournalDomainItems(
          journalDb,
          { sessionId, epoch: 'epoch' },
          { kind: 'context-floor' }
        )
        return res.kind === 'context-floor' ? res.floor : null
      },
      promptItem: async (end: 'first' | 'last') => {
        guard()
        return readJournalDomainPromptItem(scope(), end)
      },
      newestTurn: async () => {
        guard()
        return journalDomainNewestTurn(scope())
      },
      namedTurn: async (turnId: string) => {
        guard()
        const res = readJournalDomainItems(
          journalDb,
          { sessionId, epoch: 'epoch' },
          { kind: 'named-turn', turnId }
        )
        return res.kind === 'named-turn' ? res.turn : { scope: null, removed: false }
      },
      turnAttribution: async (turnId: string, through: number) =>
        readJournalDomainTurnAttribution(scope(), turnId, through),
      operationWindow: async (anchors: Parameters<typeof readJournalDomainOperationWindow>[1]) =>
        readJournalDomainOperationWindow(scope(), anchors)
    }
  }
  const host = {
    deps: {
      store: {
        listConversations: () => records,
        getConversation: (id: string) => records.find((entry) => entry.sessionId === id),
        isSessionTabVisible: () => true,
        getVisibleSessionTabIndex: () => new Map()
      }
    },
    readUsageLimitContinue: async () => usageLimitContinue,
    currentWork: async (sessionId: string): Promise<ObservedWork> => {
      currentWorkCalls += 1
      if (scheduleContinueOnWorkCall > 0 && currentWorkCalls >= scheduleContinueOnWorkCall) {
        usageLimitContinue = { state: 'scheduled' }
      }
      if (journalClosed || (closeWorkOnCall > 0 && currentWorkCalls >= closeWorkOnCall)) {
        throw new AgentSessionJournalError('journal_closed', 'closed')
      }
      const latest = latestBoundaryTurn(sessionId)
      return {
        working: () => currentWorkRunning,
        activeTurn: () => null,
        publishedLatestTurn: () => latest
      }
    },
    journalReads: async (sessionId: string) => readsFor(sessionId)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host fixture implements the read surface used here.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
})

afterEach(() => {
  setStructuredAgentSessionHost(null)
  journalDb.close()
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

it('alerts Home Chat once for a side-chat failure and ignores replay and concurrent duplicates', async () => {
  const itemId = writeTurn(SIDE, 'turn-1', 'completed', 'failure')
  const failure = failedTurn(SIDE, itemId)

  await Promise.all([
    settleBotRequestFailure(runtime(), failure),
    settleBotRequestFailure(runtime(), failure)
  ])
  await settleBotRequestFailure(runtime(), failure)

  const mail = homeMail()
  expect(mail).toHaveLength(1)
  expect(mail[0]!.id).toBe(sideChatFailureAlertId(SIDE, failure))
  expect(mail[0]!.from_handle).toBe(`orca_session_id:${SIDE}`)
  expect(mail[0]!.type).toBe('status')
  expect(mail[0]!.priority).toBe('high')
  expect(mail[0]!.subject).toBe('Side chat failed: Slack thread: deploy check')
  expect(mail[0]!.body).toContain('Slack thread: deploy check')
  expect(mail[0]!.body).not.toContain('secret-token-12345')
  expect(woke).toEqual([{ to: `orca_session_id:${HOME}`, type: 'status' }])

  // Delivery-level proof: an idle Home Chat wakes immediately without parking the alert.
  const delivered: string[][] = []
  const homeMailbox = `orca_session_id:${HOME}`
  const delivery = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (handle) =>
      handle === homeMailbox ? { sessionId: HOME, dispatchId: null } : null,
    mailboxEnded: () => false,
    unresolvedCustody: () => 'elsewhere',
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'Side chat', agent: null }),
    host: {
      send: async (input) => {
        delivered.push(
          orchestrationMailNotice(input.body.from)?.messages.map(({ messageId }) => messageId) ?? []
        )
        input.admitted?.()
        return { kind: 'sent', state: 'accepted' }
      },
      observe: async () => ({ kind: 'accepted' }),
      wakeQueue: () => undefined,
      withdraw: async () => ({ kind: 'accepted' }),
      idle: async () => true,
      canJoinTurn: async () => false,
      currentFence: () => 1,
      watchJournal: () => () => {}
    }
  })
  await new Promise<void>((resolve) => delivery.deliverForHandle(homeMailbox, undefined, resolve))
  expect(delivered).toEqual([[mail[0]!.id]])
})

it('alerts on provider death interruptions and group room member chats, but skips plain interruptions', async () => {
  const itemId = writeTurn(SIDE, 'turn-death', 'running')
  await settleBotRequestFailure(runtime(), failedTurn(SIDE, itemId, { outcome: 'interruption' }))
  expect(homeMail()).toHaveLength(0)

  await settleBotRequestFailure(
    runtime(),
    failedTurn(SIDE, itemId, {
      outcome: 'interruption',
      death: {
        fence: 1,
        generation: 'gen-1',
        cause: 'exit',
        rootGone: true,
        duringStartup: false,
        endedAt: { epoch: 'epoch', sequence: 1 },
        reason: 'process exited',
        observedAt: 10
      }
    })
  )
  expect(homeMail()).toHaveLength(1)

  const roomTurn = writeTurn(GROUP_MEMBER, 'turn-room', 'completed', 'failure')
  await settleBotRequestFailure(runtime(), failedTurn(GROUP_MEMBER, roomTurn))
  expect(homeMail()).toHaveLength(2)
  expect(homeMail()[1]!.from_handle).toBe(`orca_session_id:${GROUP_MEMBER}`)
})

it('still alerts a side chat whose first prompt was a runsIn: chat automation when a later turn fails', async () => {
  writePrompt(SIDE, 'chat-auto-open', {
    kind: 'message',
    role: 'user',
    origin: 'automation-run',
    automationRun: {
      runId: 'run-chat-1',
      automation: {
        id: 'auto-chat',
        name: 'Targeted check',
        enabled: true,
        nextRunAt: 1,
        updatedAt: 1,
        dtstart: 1,
        rrule: 'FREQ=DAILY',
        workspaceId: WORKSPACE
      },
      trigger: 'scheduled',
      instructionsLength: 5
    },
    blocks: [{ type: 'text', text: 'Check' }]
  })
  writePrompt(SIDE, 'user-followup', {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Now do this' }]
  })
  const userTurn = writeTurn(SIDE, 'turn-after-chat-auto', 'completed', 'failure')
  await settleBotRequestFailure(runtime(), failedTurn(SIDE, userTurn))
  expect(homeMail()).toHaveLength(1)
  expect(homeMail()[0]!.from_handle).toBe(`orca_session_id:${SIDE}`)
})

it('still alerts a user follow-up failure after a deleted first-prompt automation', async () => {
  writePrompt(SIDE, 'deleted-auto-open', {
    kind: 'message',
    role: 'user',
    origin: 'automation-run',
    automationRun: {
      runId: 'run-del-1',
      automation: {
        id: 'auto-deleted',
        name: 'Deleted check',
        enabled: true,
        nextRunAt: 1,
        updatedAt: 1,
        dtstart: 1,
        rrule: 'FREQ=DAILY',
        workspaceId: WORKSPACE
      },
      trigger: 'scheduled',
      instructionsLength: 5
    },
    blocks: [{ type: 'text', text: 'Check' }]
  })
  writePrompt(SIDE, 'user-after-deleted-auto', {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Follow up' }]
  })
  const userTurn = writeTurn(SIDE, 'turn-after-deleted-auto', 'completed', 'failure')
  await settleBotRequestFailure(runtime(), failedTurn(SIDE, userTurn))
  expect(homeMail()).toHaveLength(1)
})

it('alerts on a latest refused send and skips when a newer turn or prompt supersedes it', async () => {
  writePrompt(SIDE, 'ref-1', {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'hi' }]
  })
  await settleBotRequestFailure(runtime(), refusedSendFailure(SIDE, 'ref-1'))
  expect(homeMail()).toHaveLength(1)

  writePrompt(SIDE, 'ref-2', {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'two' }]
  })
  writeTurn(SIDE, 'turn-after-ref', 'completed', 'success')
  await settleBotRequestFailure(runtime(), refusedSendFailure(SIDE, 'ref-2'))
  expect(homeMail()).toHaveLength(1)
})

it('skips usage-limit continues, worker chats, Home Chat, background/automation chats, superseded/cleared turns, sender rejections, and closed journals', async () => {
  // 1. failed-continues
  const t1 = writeTurn(SIDE, 'turn-ul', 'completed', 'failure')
  usageLimitContinue = { state: 'scheduled' }
  await settleBotRequestFailure(runtime(), failedTurn(SIDE, t1))
  expect(homeMail()).toHaveLength(0)
  usageLimitContinue = undefined

  // 2. dispatched worker chat
  const t2 = writeTurn(SIDE, 'turn-worker', 'completed', 'failure')
  const run = db.createRun({
    objective: 'coord',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: HOME
  })
  const task = db.createTask({ runId: run.id, spec: 'work' })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    creator: { kind: 'session', orcaSessionId: HOME },
    maxDepth: 10,
    assigneeHandle: `orca_session_id:${SIDE}`
  })
  await settleBotRequestFailure(runtime(), failedTurn(SIDE, t2))
  expect(homeMail()).toHaveLength(0)
  db.completeDispatch(dispatch.id)

  // 3. Home Chat itself
  const tHome = writeTurn(HOME, 'turn-home', 'completed', 'failure')
  await settleBotRequestFailure(runtime(), failedTurn(HOME, tHome))
  expect(homeMail()).toHaveLength(0)

  // 4. background run & automation run's own chat
  const tBg = writeTurn(SIDE, 'turn-bg', 'completed', 'failure')
  lookAroundSession = SIDE
  await settleBotRequestFailure(runtime(), failedTurn(SIDE, tBg))
  expect(homeMail()).toHaveLength(0)
  lookAroundSession = null

  writePrompt(AUTO_CHAT, 'auto-open', {
    kind: 'message',
    role: 'user',
    origin: 'automation-run',
    blocks: [{ type: 'text', text: 'Run nightly audit' }]
  })
  const tAuto = writeTurn(AUTO_CHAT, 'turn-auto', 'completed', 'failure')
  await settleBotRequestFailure(runtime(), failedTurn(AUTO_CHAT, tAuto))
  expect(homeMail()).toHaveLength(0)

  // 5. newer turn running, newer turn committed, context clear
  const tOld = writeTurn(SIDE, 'turn-old', 'completed', 'failure')
  currentWorkRunning = true
  await settleBotRequestFailure(runtime(), failedTurn(SIDE, tOld))
  expect(homeMail()).toHaveLength(0)
  currentWorkRunning = false

  writeTurn(SIDE, 'turn-newer', 'completed', 'success')
  await settleBotRequestFailure(runtime(), failedTurn(SIDE, tOld))
  expect(homeMail()).toHaveLength(0)

  const tCleared = writeTurn(SIDE, 'turn-cleared', 'completed', 'failure')
  writeClear(SIDE, 'clear-1')
  await settleBotRequestFailure(runtime(), failedTurn(SIDE, tCleared))
  expect(homeMail()).toHaveLength(0)

  // 6. sender-own rejection, closed journal on first read and on second currentWork check
  const tRej = writeTurn(SIDE, 'turn-rej', 'completed', 'failure')
  await settleBotRequestFailure(runtime(), failedTurn(SIDE, tRej, { errorKind: 'emptyMessage' }))
  expect(homeMail()).toHaveLength(0)

  journalClosed = true
  await settleBotRequestFailure(runtime(), failedTurn(SIDE, tRej))
  expect(homeMail()).toHaveLength(0)
  journalClosed = false

  currentWorkCalls = 0
  closeWorkOnCall = 2
  await settleBotRequestFailure(runtime(), failedTurn(SIDE, tRej))
  expect(homeMail()).toHaveLength(0)
  closeWorkOnCall = 0

  // 7. usage-limit continue becomes scheduled while waiting for the Home lock
  currentWorkCalls = 0
  scheduleContinueOnWorkCall = 1
  await settleBotRequestFailure(runtime(), failedTurn(SIDE, tRej))
  expect(homeMail()).toHaveLength(0)
  scheduleContinueOnWorkCall = 0
  usageLimitContinue = undefined
})

it('falls back to owner Home when a teammate share is revoked before or during the teammate Home lock', async () => {
  db.recordBotConversationActsFor(SIDE, {
    actsFor: [
      { kind: 'person', source: 'orca', userId: 'acct-tm', role: 'member', workspaceId: null }
    ]
  })
  const withShare = makeTestBot({
    id: 'bot-1',
    name: 'Bot',
    agent: 'codex',
    folderWorkspaceId: FOLDER,
    chatSessionId: HOME,
    shares: [
      {
        kind: 'account',
        shareId: 'share-1',
        accountId: 'acct-tm',
        email: 'tm@example.com',
        addedAt: 1,
        acceptedAt: 1,
        homeSessionId: TEAMMATE_HOME
      }
    ]
  })
  const withoutShare = makeTestBot({
    id: 'bot-1',
    name: 'Bot',
    agent: 'codex',
    folderWorkspaceId: FOLDER,
    chatSessionId: HOME,
    shares: []
  })
  // Revoked before withChat opens teammate Home (call 4) and revoked during in-lock awaits (call 5).
  for (const [turnId, revokeAfter] of [
    ['turn-revoked-before-lock', 3],
    ['turn-revoked-in-lock', 4]
  ] as const) {
    let listCalls = 0
    const itemId = writeTurn(SIDE, turnId, 'completed', 'failure')
    const rt = runtime({
      botList: () => {
        listCalls += 1
        return [listCalls <= revokeAfter ? withShare : withoutShare]
      }
    })
    await settleBotRequestFailure(rt, failedTurn(SIDE, itemId))
  }
  expect(homeMail()).toHaveLength(2)
  expect(
    db.db
      .prepare('SELECT COUNT(*) AS count FROM messages WHERE to_handle = ?')
      .get(`orca_session_id:${TEAMMATE_HOME}`)?.count
  ).toBe(0)
})
