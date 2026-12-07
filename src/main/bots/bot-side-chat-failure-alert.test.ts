import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import Database from '../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainItem } from '../native-chat/agent-session-journal/journal-domain-item'
import { readJournalSqlStatusState } from '../native-chat/agent-session-journal/journal-sql-status-state'
import { JournalSqlStatusContext } from '../native-chat/agent-session-journal/journal-sql-status-context'
import { JournalSqlScope } from '../native-chat/agent-session-journal/journal-sql-scope'
import { readJournalDomainTurnAttribution } from '../native-chat/agent-session-journal/journal-domain-turn-attribution'
import { readJournalDomainOperationWindow } from '../native-chat/agent-session-journal/journal-domain-operation-window'
import { AgentSessionJournalError } from '../native-chat/agent-session-journal/writing/journal-write-guards'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionRequestFailure } from '../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { settleBotRequestFailure } from '../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import { codexTurnLifecycleIdentity } from '../codex/structured/journal/codex-structured-journal-translation-turns'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  agentSessionFailureFact,
  type AgentSessionFailureKind
} from '../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalSnapshot } from '../../shared/agent-session/journal/agent-session-journal-types'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from './bot.test-fixture'
import { sideChatFailureAlertId } from './bot-side-chat-failure-alert'

const HOME = testOrcaSessionId('00000000-0000-4000-8000-000000000001')
const SIDE = testOrcaSessionId('00000000-0000-4000-8000-000000000002')
const FOLDER = 'folder-bot-1'
const WORKSPACE = folderWorkspaceKey(FOLDER)

let dir = ''
let journalDb: Database
let db: OrchestrationDb
let now = 1_800_000_000_000
let woke: { to: string; type: string }[] = []
let usageLimitContinue: { state: 'scheduled' } | undefined
let currentWorkState: { working: boolean; activeTurn: unknown } = {
  working: false,
  activeTurn: null
}
let lookAroundSession: string | null = null
let automationRuns: { id: string; automationId: string; chatSessionId: string | null }[] = []
let automationRunsIn: 'new' | 'chat' = 'new'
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

function writeTurn(
  sessionId: string,
  turnId: string,
  state: 'running' | 'completed' | 'interrupted',
  outcome?: 'success' | 'failure'
): string {
  const identity = codexTurnLifecycleIdentity(sessionId, turnId)
  journalDb.exec('BEGIN IMMEDIATE')
  try {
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
    journalDb.exec('COMMIT')
  } catch (error) {
    journalDb.exec('ROLLBACK')
    throw error
  }
  return agentJournalItemKey(identity)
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

function runtime() {
  const bot = makeTestBot({
    id: 'bot-1',
    name: 'Bot',
    agent: 'codex',
    folderWorkspaceId: FOLDER,
    chatSessionId: HOME
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only members read on this path.
  return {
    bots: { list: () => [bot], setHome: async () => bot },
    getOrchestrationDb: () => db,
    ensureStructuredAgentSessionHost: async () => {},
    notifyMessageArrived: (to: string, type: string) => woke.push({ to, type }),
    lookAround: {
      botOfLook: (id: string) => (id === lookAroundSession ? bot.id : null),
      botOfTidyUp: () => null
    },
    listAutomationRuns: () => automationRuns,
    showAutomation: () => ({ id: 'auto-1', bot: { botId: bot.id, runsIn: automationRunsIn } })
  } as never
}

function homeMail() {
  return db.db
    .prepare(
      'SELECT id, from_handle, to_handle, type, subject, body FROM messages WHERE to_handle = ? ORDER BY sequence'
    )
    .all(`orca_session_id:${HOME}`) as {
    id: string
    from_handle: string
    to_handle: string
    type: string
    subject: string
    body: string
  }[]
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-side-chat-failure-'))
  journalDb = new Database(join(dir, 'journal.sqlite'))
  migrateJournalDomainSchema(journalDb)
  ensureAgentSessionAttachmentClaimTables(journalDb)
  for (const sessionId of [HOME, SIDE]) {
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
  currentWorkState = { working: false, activeTurn: null }
  lookAroundSession = null
  automationRuns = []
  automationRunsIn = 'new'
  journalClosed = false

  const records = [record(HOME, 'Home'), record(SIDE, 'Slack thread: deploy check')]
  const readsFor = (sessionId: string) => {
    const scope = () => new JournalSqlScope(journalDb, sessionId, 'epoch')
    return {
      statusState: async (fence?: number | null) => {
        if (journalClosed) {
          throw new AgentSessionJournalError('journal_closed', 'closed')
        }
        return readJournalSqlStatusState(new JournalSqlStatusContext(scope()), fence)
      },
      item: async (itemId: string) => new JournalSqlStatusContext(scope()).displayed(itemId),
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
    currentWork: async () => currentWorkState,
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
  expect(mail[0]!.subject).toBe('Side chat failed: Slack thread: deploy check')
  expect(mail[0]!.body).toContain('Slack thread: deploy check')
  expect(mail[0]!.body).not.toContain('secret-token-12345')
  expect(woke).toEqual([{ to: `orca_session_id:${HOME}`, type: 'status' }])
})

it('alerts on provider death interruptions, but skips interruptions without observed death', async () => {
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
  expect(woke).toHaveLength(1)
})

it('skips usage-limit auto-continues, worker chats, Home Chat, background/automation chats, newer turns, sender rejections, and closed journals', async () => {
  // 1. failed-continues (usage-limit scheduled)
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

  automationRuns = [{ id: 'run-1', automationId: 'auto-1', chatSessionId: SIDE }]
  automationRunsIn = 'new'
  await settleBotRequestFailure(runtime(), failedTurn(SIDE, tBg))
  expect(homeMail()).toHaveLength(0)
  automationRuns = []

  // 5. newer turn running or latest request moved on
  const tOld = writeTurn(SIDE, 'turn-old', 'completed', 'failure')
  currentWorkState = { working: true, activeTurn: { turnId: 'turn-live' } }
  await settleBotRequestFailure(runtime(), failedTurn(SIDE, tOld))
  expect(homeMail()).toHaveLength(0)
  currentWorkState = { working: false, activeTurn: null }

  writeTurn(SIDE, 'turn-newer', 'completed', 'success')
  await settleBotRequestFailure(runtime(), failedTurn(SIDE, tOld))
  expect(homeMail()).toHaveLength(0)

  // 6. sender-own rejection & closed journal
  const tRej = writeTurn(SIDE, 'turn-rej', 'completed', 'failure')
  await settleBotRequestFailure(runtime(), failedTurn(SIDE, tRej, { errorKind: 'emptyMessage' }))
  expect(homeMail()).toHaveLength(0)

  journalClosed = true
  await settleBotRequestFailure(runtime(), failedTurn(SIDE, tRej))
  expect(homeMail()).toHaveLength(0)
})
