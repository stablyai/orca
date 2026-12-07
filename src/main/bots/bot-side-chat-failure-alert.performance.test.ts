import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainItem } from '../native-chat/agent-session-journal/journal-domain-item'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { applyJournalDomainDispatch } from '../native-chat/agent-session-journal/journal-domain-dispatch'
import { readJournalDomainPromptItem } from '../native-chat/agent-session-journal/journal-domain-send-and-prompt-reads'
import { journalDomainNewestTurn } from '../native-chat/agent-session-journal/journal-domain-input-populations'
import { readJournalDomainItems } from '../native-chat/agent-session-journal/journal-sql-item-reads'
import { JournalSqlStatusContext } from '../native-chat/agent-session-journal/journal-sql-status-context'
import { JournalSqlScope } from '../native-chat/agent-session-journal/journal-sql-scope'
import { readJournalDomainTurnAttribution } from '../native-chat/agent-session-journal/journal-domain-turn-attribution'
import { readJournalDomainOperationWindow } from '../native-chat/agent-session-journal/journal-domain-operation-window'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionObservedWork } from '../native-chat/agent-session-wire/observations/structured-agent-session-observed-work'
import type { StructuredAgentSessionRequestFailure } from '../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { settleBotRequestFailure } from '../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import { codexTurnLifecycleIdentity } from '../codex/structured/journal/codex-structured-journal-translation-turns'
import { codexProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../shared/agent-session/failures/agent-session-failure-words'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from './bot.test-fixture'

const HOME = testOrcaSessionId('00000000-0000-4000-8000-000000000011')
const SIDE = testOrcaSessionId('00000000-0000-4000-8000-000000000012')
const FOLDER = 'folder-perf-bot'
const WORKSPACE = folderWorkspaceKey(FOLDER)

const dirs: string[] = []
afterEach(() => {
  setStructuredAgentSessionHost(null)
  while (dirs.length) {
    rmSync(dirs.pop()!, { recursive: true, force: true })
  }
})

type ObservedWork = Pick<
  StructuredAgentSessionObservedWork,
  'working' | 'activeTurn' | 'publishedLatestTurn'
>

function runAtScale(historicalFailures: number) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-side-chat-perf-'))
  dirs.push(dir)
  const journalDb = new Database(join(dir, 'journal.sqlite'))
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
  const db = new OrchestrationDb(join(dir, 'orchestration.db'))
  const target = { sessionId: SIDE, epoch: 'epoch' }
  const facts = {
    identity: {
      sessionId: SIDE,
      workspaceId: WORKSPACE,
      hostId: 'host',
      agent: 'codex' as const,
      providerHandle: codexProviderHandle('thread')
    }
  }
  let now = 1_800_000_000_000
  journalDb.exec('BEGIN IMMEDIATE')
  for (let i = 0; i < historicalFailures; i += 1) {
    const msgId = `rej-${i}`
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: `msg ${i}` }]
    }
    applyJournalDomainSubmission(
      journalDb,
      dir,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId: msgId,
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint(SIDE, body),
          fence: 1,
          origin: 'client',
          source: { kind: 'user' },
          handoverRecorded: true
        }
      },
      facts,
      now++
    )
    const rejection = agentSessionFailureWords(agentSessionFailureFact('contextFull'), {
      surface: 'rejection'
    })
    applyJournalDomainDispatch(
      journalDb,
      target,
      {
        kind: 'dispatch',
        input: {
          clientMessageId: msgId,
          fence: 1,
          state: 'rejected',
          ...rejection
        }
      },
      now++
    )
  }
  const identity = codexTurnLifecycleIdentity(SIDE, 'newest-turn')
  applyJournalDomainItem(
    journalDb,
    target,
    {
      kind: 'item',
      identity,
      body: { kind: 'turn', turnId: 'newest-turn', state: 'completed', outcome: 'failure' },
      options: { turnScope: { kind: 'thread' }, fence: 1 }
    },
    now++
  )
  journalDb.exec('COMMIT')
  const itemId = agentJournalItemKey(identity)

  let examinedRows = 0
  let currentWorkReads = 0
  let listAutomationRunsCalls = 0
  let showAutomationCalls = 0

  const makeScope = () => {
    const scope = new JournalSqlScope(journalDb, SIDE, 'epoch')
    const original = scope.examined.bind(scope)
    scope.examined = <T extends SqliteRow>(row: T) => {
      examinedRows += 1
      return original(row)
    }
    return scope
  }
  const latest = (() => {
    const scope = new JournalSqlScope(journalDb, SIDE, 'epoch')
    const row = journalDb
      .prepare(
        `SELECT item_id, payload_json FROM journal_items
         WHERE session_id = ? AND epoch = 'epoch' AND hidden = 0 AND turn_marker = 1
         ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1`
      )
      .get(SIDE)!
    const parsed = scope.decode<AgentJournalRenderItem>(row.payload_json)
    return {
      itemId: String(row.item_id),
      observedAt: parsed.observedAt,
      turn: readAgentJournalTurn(parsed.body)!
    }
  })()

  const records = [
    {
      sessionId: HOME,
      provider: 'codex' as const,
      location: { workspaceId: WORKSPACE },
      currentFence: 1
    },
    {
      sessionId: SIDE,
      provider: 'codex' as const,
      location: { workspaceId: WORKSPACE },
      currentFence: 1,
      conversationName: 'Side chat'
    }
  ]
  const host = {
    deps: {
      store: {
        listConversations: () => records,
        getConversation: (id: string) => records.find((r) => r.sessionId === id),
        isSessionTabVisible: () => true,
        getVisibleSessionTabIndex: () => new Map()
      }
    },
    readUsageLimitContinue: async () => undefined,
    currentWork: async (): Promise<ObservedWork> => {
      currentWorkReads += 1
      return {
        working: () => false,
        activeTurn: () => null,
        publishedLatestTurn: () => latest
      }
    },
    journalReads: async () => ({
      item: async (id: string) => new JournalSqlStatusContext(makeScope()).displayed(id),
      contextFloor: async () => {
        const res = readJournalDomainItems(journalDb, target, { kind: 'context-floor' })
        return res.kind === 'context-floor' ? res.floor : null
      },
      promptItem: async (end: 'first' | 'last') => readJournalDomainPromptItem(makeScope(), end),
      newestTurn: async () => journalDomainNewestTurn(makeScope()),
      namedTurn: async (turnId: string) => {
        const res = readJournalDomainItems(journalDb, target, { kind: 'named-turn', turnId })
        return res.kind === 'named-turn' ? res.turn : { scope: null, removed: false }
      },
      turnAttribution: async (turnId: string, through: number) =>
        readJournalDomainTurnAttribution(
          new JournalSqlScope(journalDb, SIDE, 'epoch'),
          turnId,
          through
        ),
      operationWindow: async (anchors: Parameters<typeof readJournalDomainOperationWindow>[1]) =>
        readJournalDomainOperationWindow(new JournalSqlScope(journalDb, SIDE, 'epoch'), anchors)
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the read surface used here.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)

  const bot = makeTestBot({
    id: 'bot-perf',
    name: 'PerfBot',
    agent: 'codex',
    folderWorkspaceId: FOLDER,
    chatSessionId: HOME
  })
  let notified = 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime supplies only members read on this path.
  const runtime = {
    bots: { list: () => [bot], setHome: async () => bot },
    getOrchestrationDb: () => db,
    ensureStructuredAgentSessionHost: async () => {},
    notifyMessageArrived: () => {
      notified += 1
    },
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
    listAutomationRuns: () => {
      listAutomationRunsCalls += 1
      return []
    },
    showAutomation: () => {
      showAutomationCalls += 1
      throw new Error('unexpected')
    }
  } as never

  const snapshot: AgentJournalSnapshot = {
    sessionId: SIDE,
    cursor: { epoch: 'epoch', sequence: 1 },
    items: [
      {
        itemId,
        revision: 1,
        sequence: 1,
        observedAt: now,
        body: { kind: 'turn', turnId: 'newest-turn', state: 'completed', outcome: 'failure' }
      },
      {
        itemId: `${itemId}:err`,
        revision: 1,
        sequence: 2,
        observedAt: now,
        turnScope: { kind: 'turn', turnItemId: itemId },
        body: { kind: 'status', tone: 'error', text: 'Provider error' }
      }
    ],
    submissions: []
  }
  const failure: StructuredAgentSessionRequestFailure = {
    sessionId: SIDE,
    agent: 'codex',
    kind: 'turn',
    id: itemId,
    outcome: 'failure',
    read: async () => snapshot
  }

  return {
    async measure() {
      try {
        // 50 concurrent duplicates must deduplicate in-flight so freshness runs once.
        await Promise.all(
          Array.from({ length: 50 }, () => settleBotRequestFailure(runtime, failure))
        )
        const firstExamined = examinedRows
        const firstWorkReads = currentWorkReads
        // Replays after insert hit db.getMessageById and perform zero journal/work reads.
        await settleBotRequestFailure(runtime, failure)
        const mailCount = Number(
          db.db
            .prepare('SELECT COUNT(*) AS count FROM messages WHERE to_handle = ?')
            .get(`orca_session_id:${HOME}`)?.count ?? 0
        )
        return {
          mailCount,
          notified,
          firstExamined,
          afterReplayExamined: examinedRows,
          firstWorkReads,
          afterReplayWorkReads: currentWorkReads,
          listAutomationRunsCalls,
          showAutomationCalls
        }
      } finally {
        journalDb.close()
        db.close()
      }
    }
  }
}

it('keeps freshness and automation checks O(1) across N and 10N historical failures and concurrent duplicates', async () => {
  const n = await runAtScale(100).measure()
  const tenN = await runAtScale(1000).measure()

  for (const result of [n, tenN]) {
    expect(result.mailCount).toBe(1)
    expect(result.notified).toBe(1)
    expect(result.listAutomationRunsCalls).toBe(0)
    expect(result.showAutomationCalls).toBe(0)
    expect(result.firstWorkReads).toBe(2)
    expect(result.afterReplayWorkReads).toBe(2)
    expect(result.afterReplayExamined).toBe(result.firstExamined)
  }
  // Exact constant row examination regardless of 10x historical rejected submissions.
  expect(tenN.firstExamined).toBe(n.firstExamined)
  expect(tenN.firstExamined).toBeLessThanOrEqual(12)
})
