import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { openStructuredAgentSessionConversationJournal } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { refreshOpenStructuredAgentSessionAtRestHistory } from '../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-refresh'
import type { StructuredAgentSessionHostSession } from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { recordingStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import type { StructuredAgentRegistration } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../acp/antigravity-acp-launch-spec'

export const TEST_NOW = 1_800_000_000_000
export const TEST_PROVIDER_SESSION_ID = 'agy-conv-57551'

function antigravityRecord(
  sessionId: string,
  geminiHome: string,
  providerSessionId = TEST_PROVIDER_SESSION_ID
): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: literal record fixture matching AgentSessionRecord fields read by open/reconcile.
  return {
    schemaVersion: 2,
    sessionId,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'workspace-1',
      workspaceKind: 'git-worktree'
    },
    provider: 'antigravity',
    providerHandleChain: [
      {
        linkId: 'link-1',
        handle: {
          agent: 'antigravity',
          transport: 'acp',
          nativeId: providerSessionId
        },
        origin: 'created',
        mintedAtFence: 1,
        observedAt: TEST_NOW
      }
    ],
    accountHome: { variable: 'GEMINI_HOME', path: geminiHome },
    lease: {
      sessionId,
      runtimeKind: 'native',
      runtimeFence: 1,
      handoffStage: null,
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: TEST_NOW,
      lastRenewedAt: TEST_NOW,
      handoffOperationId: null,
      claimKeyId: 'key-1',
      claimStatus: 'released',
      unreconciled: false,
      deathEvidence: null
    },
    createdAt: TEST_NOW,
    updatedAt: TEST_NOW
  } as unknown as AgentSessionRecord
}

const roots: string[] = []
const closers: (() => Promise<void>)[] = []

export async function cleanupAntigravityReconcileHarnesses(): Promise<void> {
  for (const close of closers.splice(0)) {
    await close()
  }
  for (const root of roots.splice(0)) {
    await closeTestAgentSessionDatabase(join(root, 'state'))
    await rm(root, { recursive: true, force: true })
  }
}

export async function setupAntigravityReconcileHarness(sessionId: string) {
  const root = await mkdtemp(join(tmpdir(), 'orca-agy-reconcile-'))
  roots.push(root)
  const geminiHome = join(root, '.gemini')
  const logsDir = join(
    geminiHome,
    'antigravity-cli',
    'brain',
    TEST_PROVIDER_SESSION_ID,
    '.system_generated',
    'logs'
  )
  await mkdir(logsDir, { recursive: true })
  const transcriptPath = join(logsDir, 'transcript_full.jsonl')
  const record = antigravityRecord(sessionId, geminiHome)
  const view = agentSessionConversationView(record)
  const journalDatabase = await openTestAgentSessionDatabase(join(root, 'state'))
  const { logger } = recordingStructuredAgentSessionLogger()
  const store = {
    getConversation: () => view,
    replacedRuntime: () => undefined,
    usageLimitContinueCancelReceipt: () => undefined
  }
  const agents = {
    registration: (agent: string) =>
      agent === 'antigravity'
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test registration exposes only reconcileAtRestHistory.
          ({
            adapter: { reconcileAtRestHistory: ANTIGRAVITY_LAUNCH_SPEC.reconcileAtRestHistory }
          } as unknown as StructuredAgentRegistration)
        : null
  }

  const writeTranscript = async (lines: readonly string[], mtimeOffsetSec = 0) => {
    await writeFile(transcriptPath, `${lines.join('\n')}\n`, 'utf8')
    const stamp = new Date(TEST_NOW + (1000 + mtimeOffsetSec) * 1000)
    await utimes(transcriptPath, stamp, stamp)
  }

  const openForWrite = async () =>
    (
      await openStructuredAgentSessionConversationJournal({ journalDatabase, logger }, view, {
        acquisition: true
      })
    ).session.journal

  const refreshAtRest = async (
    opened: StructuredAgentSessionHostSession,
    overrideView = view,
    signal?: AbortSignal
  ) => {
    const sessions = new Map<string, StructuredAgentSessionHostSession>([[sessionId, opened]])
    await refreshOpenStructuredAgentSessionAtRestHistory(
      {
        deps: {
          store: { ...store, getConversation: () => overrideView },
          logger,
          agents
        },
        sessions,
        isStarting: () => false,
        ...(signal ? { signal } : {})
      },
      sessionId
    )
  }

  const openAtRest = async (overrideView = view) => {
    const opened = (
      await openStructuredAgentSessionConversationJournal(
        {
          journalDatabase,
          logger,
          agents,
          store: { ...store, getConversation: () => overrideView }
        },
        overrideView
      )
    ).session
    closers.push(() => opened.journal.close())
    await refreshAtRest(opened, overrideView)
    return opened
  }

  const readItems = async (
    journal: StructuredAgentSessionHostSession['journal']
  ): Promise<readonly AgentJournalRenderItem[]> => {
    const frame = await journal.history({ direction: 'tail' })
    return frame.result.ok ? frame.result.page.items : []
  }

  return {
    root,
    geminiHome,
    logsDir,
    view,
    record,
    logger,
    agents,
    store,
    journalDatabase,
    transcriptPath,
    writeTranscript,
    openForWrite,
    openAtRest,
    refreshAtRest,
    readItems
  }
}

export async function seedCompletedNativeTurn(
  journal: Awaited<
    ReturnType<Awaited<ReturnType<typeof setupAntigravityReconcileHarness>>['openForWrite']>
  >,
  input: {
    sessionId: string
    clientMessageId: string
    prompt: string | AgentJournalMessageItem
    reply: string
    toolCall?: { id: string; name: string }
    turnIndex: number
  }
) {
  const userItem = await journal.appendItem(
    { provider: 'orca', clientMessageId: input.clientMessageId },
    typeof input.prompt === 'string'
      ? { kind: 'message', role: 'user', blocks: [{ type: 'text', text: input.prompt }] }
      : input.prompt,
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const turnKey = `p:${TEST_PROVIDER_SESSION_ID}:prompt:${input.clientMessageId}`
  const turnItem = await journal.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId: input.sessionId,
      recordId: `turn-lifecycle:${turnKey}`
    },
    {
      kind: 'turn',
      turnId: turnKey,
      state: 'completed',
      outcome: 'success',
      startedAt: TEST_NOW + input.turnIndex * 1000,
      completedAt: TEST_NOW + input.turnIndex * 1000 + 500,
      userItemId: userItem.itemId
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  if (input.toolCall) {
    await journal.appendItem(
      {
        provider: 'legacy',
        agent: 'antigravity',
        sessionId: input.sessionId,
        recordId: `item:p:${TEST_PROVIDER_SESSION_ID}:tool:${input.toolCall.id}`
      },
      {
        kind: 'tool-call',
        callId: input.toolCall.id,
        name: input.toolCall.name,
        input: { path: 'src/index.ts' },
        state: 'completed'
      },
      { fence: 1, turnScope: { kind: 'turn', turnItemId: turnItem.itemId } }
    )
  }
  await journal.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId: input.sessionId,
      recordId: `item:p:${TEST_PROVIDER_SESSION_ID}:reply:${input.clientMessageId}`
    },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: input.reply }] },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: turnItem.itemId } }
  )
  return { userItem, turnItem }
}

export async function seedCancelledNativeTurn(
  journal: Awaited<
    ReturnType<Awaited<ReturnType<typeof setupAntigravityReconcileHarness>>['openForWrite']>
  >,
  input: { sessionId: string; clientMessageId: string; prompt: string; turnIndex: number }
) {
  const userItem = await journal.appendItem(
    { provider: 'orca', clientMessageId: input.clientMessageId },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: input.prompt }] },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const turnKey = `p:${TEST_PROVIDER_SESSION_ID}:prompt:${input.clientMessageId}`
  const turnItem = await journal.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId: input.sessionId,
      recordId: `turn-lifecycle:${turnKey}`
    },
    {
      kind: 'turn',
      turnId: turnKey,
      state: 'completed',
      outcome: 'cancellation',
      startedAt: TEST_NOW + input.turnIndex * 1000,
      completedAt: TEST_NOW + input.turnIndex * 1000,
      durationMs: 0,
      userItemId: userItem.itemId
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await journal.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId: input.sessionId,
      recordId: `item:p:${TEST_PROVIDER_SESSION_ID}:cancel:${input.clientMessageId}`
    },
    { kind: 'status', text: 'Cancellation requested.' },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: turnItem.itemId } }
  )
  return { userItem, turnItem }
}
