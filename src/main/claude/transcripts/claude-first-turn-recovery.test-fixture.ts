import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { afterEach, vi } from 'vitest'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { openTestAgentSessionDatabase } from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { openStructuredAgentSessionConversationJournal } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { recordingStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { claudeRecord } from '../../native-chat/agent-session-wire/recovery/testing/structured-agent-session-restart-resume.test-fixture'
import { crashCutResumeMarker } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-crash-cut-marker'
import type { StructuredAgentRegistration } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import * as heavyWorker from '../../utility-worker-host/heavy-worker-spawn'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import { claudePromptUuidForSubmission } from '../structured/lifecycle/claude-structured-session-id'
import { catchUpClaudeGoneRun } from './claude-gone-run-catch-up'

const PROVIDER = '7c0d3c55-1a2b-4c3d-8e9f-0a1b2c3d4e5f'
export const FIRST_PROMPT_UUID = claudePromptUuidForSubmission(
  claudeRecord(null, PROVIDER).sessionId,
  agentJournalSubmissionKey('prompt-1')
)
const NOW = 1_800_000_000_000
const at = (second: number) => new Date(NOW + second * 1000).toISOString()

const row = (
  uuid: string,
  parentUuid: string | null,
  second: number,
  rest: Record<string, unknown>
) => ({
  uuid,
  parentUuid,
  sessionId: PROVIDER,
  isSidechain: false,
  timestamp: at(second),
  ...rest
})
export const prompt = (uuid: string, second: number, text: string) =>
  row(uuid, null, second, { type: 'user', message: { role: 'user', content: text } })
export const reply = (
  uuid: string,
  parent: string,
  second: number,
  text: string,
  stop: string | null
) =>
  row(uuid, parent, second, {
    type: 'assistant',
    message: {
      id: `msg-${uuid}`,
      role: 'assistant',
      content: [{ type: 'text', text }],
      stop_reason: stop
    }
  })
export const turnEnded = (uuid: string, parent: string, second: number) =>
  row(uuid, parent, second, { type: 'system', subtype: 'turn_duration', durationMs: 4000 })

const roots: string[] = []
const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of closers.splice(0)) {
    await close()
  }
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

type WorkerInstrumentation = { banner: string; counters: SharedArrayBuffer }

async function installTranscriptRecoveryWorker(instrumentation?: WorkerInstrumentation) {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-transcript-worker-'))
  roots.push(root)
  const workerPath = join(root, 'claude-conversation-fork-worker-entry.cjs')
  await build({
    entryPoints: [join(__dirname, 'claude-conversation-fork-worker-entry.ts')],
    outfile: workerPath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    ...(instrumentation && { banner: { js: instrumentation.banner } }),
    external: ['@anthropic-ai/claude-agent-sdk'],
    logLevel: 'silent'
  })
  vi.spyOn(heavyWorker, 'spawnHeavyWorker').mockImplementation((file, options) => {
    if (options.name !== 'orca-claude-rewind-transcript') {
      return spawnWorkerThread(file, options)
    }
    const data = options.workerData
    const workerData =
      instrumentation && data && typeof data === 'object'
        ? { ...data, counters: instrumentation.counters }
        : data
    return spawnWorkerThread(workerPath, { ...options, workerData })
  })
}

export async function relaunchAliasedFirstTurn(
  transcript: Record<string, unknown>[],
  options: {
    instrumentation?: WorkerInstrumentation
    omitTrailingNewline?: boolean
    linePrefix?: string
  } = {}
) {
  await installTranscriptRecoveryWorker(options.instrumentation)
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-aliased-first-turn-'))
  roots.push(root)
  const configDir = join(root, 'claude')
  await mkdir(join(configDir, 'projects', '-workspace'), { recursive: true })
  const filePath = join(configDir, 'projects', '-workspace', `${PROVIDER}.jsonl`)
  const jsonl = transcript
    .map((entry) => `${options.linePrefix ?? ''}${JSON.stringify(entry)}`)
    .join('\n')
  await writeFile(filePath, options.omitTrailingNewline ? jsonl : `${jsonl}\n`)

  const base = claudeRecord(null, PROVIDER)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture record with this test's account home and run death.
  const record = {
    ...base,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: configDir },
    lease: {
      ...base.lease,
      deathEvidence: {
        kind: 'exit-observed',
        detail: 'SIGTERM',
        observedAt: NOW + 60_000,
        ownerFence: 1
      }
    }
  } as AgentSessionRecord
  const view = agentSessionConversationView(record)
  const journalDatabase = await openTestAgentSessionDatabase(join(root, 'state'))
  const { logger, entries } = recordingStructuredAgentSessionLogger()

  const live = (
    await openStructuredAgentSessionConversationJournal({ journalDatabase, logger }, view, {
      acquisition: true
    })
  ).session.journal
  const providerIdentity = {
    provider: 'claude' as const,
    sessionId: PROVIDER,
    uuid: FIRST_PROMPT_UUID
  }
  await live.appendSubmission({
    clientMessageId: 'prompt-1',
    fence: 1,
    origin: 'client',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Count to 5' }] },
    payloadFingerprint: 'fp-prompt-1'
  })
  await live.resolveDispatch({
    clientMessageId: 'prompt-1',
    fence: 1,
    state: 'accepted',
    providerIdentity
  })
  const turn = await live.appendItem(
    { provider: 'orca', clientMessageId: 'turn-1' },
    {
      kind: 'turn',
      turnId: 't1',
      state: 'running',
      startedAt: NOW + 3000,
      userItemId: agentJournalItemKey(providerIdentity)
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await live.close()

  const store = {
    getConversation: () => view,
    replacedRuntime: () => undefined,
    usageLimitContinueCancelReceipt: () => undefined
  }
  const agents = {
    registration: (agent: string) =>
      agent === 'claude'
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: open reads only the adapter's gone-run catch-up.
          ({
            adapter: { catchUpGoneRun: catchUpClaudeGoneRun }
          } as unknown as StructuredAgentRegistration)
        : null
  }
  const journal = (
    await openStructuredAgentSessionConversationJournal(
      { journalDatabase, logger, agents, store },
      view
    )
  ).session.journal
  closers.push(() => journal.close())

  const frame = await journal.history({ direction: 'tail' })
  const items: readonly AgentJournalRenderItem[] = frame.result.ok ? frame.result.page.items : []
  const text = (item: AgentJournalRenderItem) =>
    item.body.kind === 'message' && item.body.role === 'assistant'
      ? item.body.blocks.map((block) => ('text' in block ? block.text : '')).join('')
      : ''
  return {
    warnings: entries.map((entry) => `${entry.message} ${JSON.stringify(entry.fields)}`),
    warningErrors: entries
      .map((entry) => (entry.fields?.error instanceof Error ? entry.fields.error.message : null))
      .filter((message): message is string => message !== null),
    turnItemId: turn.itemId,
    turns: items.filter((item) => item.body.kind === 'turn'),
    assistantItems: items.filter(
      (item) => item.body.kind === 'message' && item.body.role === 'assistant'
    ),
    state: readAgentJournalTurn(items.find((item) => item.itemId === turn.itemId)?.body)?.state,
    stopRows: items.filter((item) => item.body.kind === 'status' && item.body.tone === 'error'),
    replies: items.map(text).filter(Boolean),
    offer: crashCutResumeMarker({
      sessionId: record.sessionId,
      cut: await journal.reads.restartCut(),
      record,
      crashedRuntime: 'last-run',
      settledSince: 0
    })
  }
}
