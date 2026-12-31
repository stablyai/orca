import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../../native-chat/agent-session-journal/database/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainItem } from '../../native-chat/agent-session-journal/items/journal-domain-item'
import { readJournalDomainPromptItem } from '../../native-chat/agent-session-journal/chat-reads/journal-domain-send-and-prompt-reads'
import { journalDomainNewestTurn } from '../../native-chat/agent-session-journal/input-order/journal-domain-input-populations'
import { readJournalDomainItems } from '../../native-chat/agent-session-journal/history/journal-sql-item-reads'
import { JournalSqlStatusContext } from '../../native-chat/agent-session-journal/status/journal-sql-status-context'
import { JournalSqlScope } from '../../native-chat/agent-session-journal/chat-reads/journal-sql-scope'
import { readJournalDomainTurnAttribution } from '../../native-chat/agent-session-journal/chat-reads/journal-domain-turn-attribution'
import { readJournalDomainOperationWindow } from '../../native-chat/agent-session-journal/operation-window/journal-domain-operation-window'
import { AgentSessionJournalError } from '../../native-chat/agent-session-journal/writing/journal-write-guards'
import { StructuredAgentSessionUsageLimitContinue } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionObservedWork } from '../../native-chat/agent-session-wire/observations/structured-agent-session-observed-work'
import type { StructuredAgentSessionRequestFailure } from '../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { settleBotRequestFailure } from '../../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import { codexTurnLifecycleIdentity } from '../../codex/structured/journal/codex-structured-journal-translation-turns'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  agentSessionFailureFact,
  type AgentSessionFailureKind
} from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../core/bot.test-fixture'
import { sideChatFailureAlertId } from './bot-side-chat-failure-alert'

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
    parts: {
      commands: {
        automations: {
          listRuns: () => [],
          show: (id: string) => {
            if (id === 'auto-chat') {
              return { id, bot: { botId: bot.id, runsIn: 'chat' as const } }
            }
            if (id === 'auto-new') {
              return { id, bot: { botId: bot.id, runsIn: 'new' as const } }
            }
            throw new Error(`unexpected showAutomation(${id})`)
          }
        }
      },
      bots: {
        lookAround: {
          botOfLook: (id: string) => (id === lookAroundSession ? bot.id : null),
          botOfTidyUp: () => null
        },
        records: { list: options?.botList ?? (() => [bot]), setHome: async () => bot }
      },
      orchestration: {
        getOrchestrationDb: () => db,
        getExistingOrchestrationDb: () => db
      },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} },
      chats: { hasPublishedStructuredAgentSessionTab: () => true },
      mail: { notifyMessageArrived: (to: string, type: string) => woke.push({ to, type }) }
    }
  } as never
}

function homeMail() {
  return db.db
    .prepare(
      'SELECT id, from_handle, to_handle, type, subject, body FROM messages WHERE to_handle = ? ORDER BY sequence'
    )
    .all(`orca_session_id:${HOME}`)
    .map((row) => ({
      id: String(row.id),
      from_handle: String(row.from_handle),
      to_handle: String(row.to_handle),
      type: String(row.type),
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
  expect(mail[0]!.subject).toBe('Side chat failed: Slack thread: deploy check')
  expect(mail[0]!.body).toContain('Slack thread: deploy check')
  expect(mail[0]!.body).not.toContain('secret-token-12345')
  expect(woke).toEqual([{ to: `orca_session_id:${HOME}`, type: 'status' }])
})

it.each(['Continue', 'ordinary message'])(
  'alerts Home once for a refused side-chat %s',
  async (send) => {
    const root = writeTurn(SIDE, 'root', 'completed', 'failure')
    const identity = { provider: 'orca', clientMessageId: 'send' } as const
    inJournalTx(() =>
      applyJournalDomainItem(
        journalDb,
        { sessionId: SIDE, epoch: 'epoch' },
        {
          kind: 'item',
          identity,
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: send }] },
          options: { turnScope: { kind: 'thread' }, fence: 1 }
        },
        now++
      )
    )
    const failure: StructuredAgentSessionRequestFailure = {
      sessionId: SIDE,
      agent: 'codex',
      kind: 'refused-send',
      id: agentJournalItemKey(identity),
      outcome: 'failure',
      read: async () => ({
        sessionId: SIDE,
        cursor: { epoch: 'epoch', sequence: 2 },
        items: [],
        submissions: [
          {
            clientMessageId: identity.clientMessageId,
            fence: 1,
            payloadFingerprint: 'send',
            dispatchState: 'rejected',
            providerItemId: null,
            submittedAt: now,
            resolvedAt: now,
            handedOverAt: now,
            ...(send === 'Continue' ? { origin: 'host', continuesTurnItemId: root } : {}),
            ...agentSessionFailureWords(agentSessionFailureFact('notSignedIn'), {
              surface: 'rejection'
            })
          }
        ]
      })
    }
    await settleBotRequestFailure(runtime(), failure)
    await settleBotRequestFailure(runtime(), failure)
    expect(homeMail().map((m) => m.id)).toEqual([sideChatFailureAlertId(SIDE, failure)])
    expect(woke).toEqual([{ to: `orca_session_id:${HOME}`, type: 'status' }])
  }
)

it.each(['refused', 'spent', 'new limit'])(
  'reports only the current failure when the next account is %s',
  async (kind) => {
    const root = writeTurn(SIDE, 'root', 'completed', 'failure')
    const itemId = kind === 'spent' ? writeTurn(SIDE, 'next', 'completed', 'failure') : root
    const cut = {
      turnItemId: kind === 'new limit' ? 'later-limit' : root,
      chain: 0,
      resetsAt: now + 1000,
      signedOut:
        kind === 'new limit'
          ? undefined
          : kind === 'spent'
            ? { cause: 'quota', at: now, turnItemId: itemId }
            : { at: now }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the switch decision and the latest journal cut are read.
    const limit = new StructuredAgentSessionUsageLimitContinue({
      host: { store: { getRecord: () => record(SIDE) } },
      now: () => now,
      sessions: new Map(),
      readLoadedCut: async () => cut,
      accountSwitch: { bind: () => {}, awaitSwitch: async () => 'stays' }
    } as never)
    Object.assign(getStructuredAgentSessionHost()!, { usageLimitContinue: limit })
    const failure = failedTurn(SIDE, itemId, { errorKind: 'usageLimitReached' })
    await settleBotRequestFailure(runtime(), failure)
    await settleBotRequestFailure(runtime(), failure)
    expect(homeMail().map((m) => m.id)).toEqual(
      kind === 'new limit' ? [] : [sideChatFailureAlertId(SIDE, failure)]
    )
  }
)
