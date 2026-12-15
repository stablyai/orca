import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { encodeClaudeProjectPath } from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { openStructuredAgentSessionConversationJournal } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { recordingStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { claudeRecord } from '../../native-chat/agent-session-wire/recovery/testing/structured-agent-session-restart-resume.test-fixture'

export const TEST_PROVIDER = '8f0e1d2c-3b4a-4958-96a7-b8c9d0e1f2a3'
export const TEST_NOW = 1_800_000_000_000
const at = (second: number) => new Date(TEST_NOW + second * 1000).toISOString()

export const claudeRow = (
  uuid: string,
  parentUuid: string | null,
  second: number,
  rest: Record<string, unknown>
) => ({
  uuid,
  parentUuid,
  sessionId: TEST_PROVIDER,
  isSidechain: false,
  timestamp: at(second),
  ...rest
})

export const claudePrompt = (uuid: string, parent: string | null, second: number, text: string) =>
  claudeRow(uuid, parent, second, { type: 'user', message: { role: 'user', content: text } })

export const claudeReply = (
  uuid: string,
  parent: string,
  second: number,
  text: string,
  stop: string | null = 'end_turn'
) =>
  claudeRow(uuid, parent, second, {
    type: 'assistant',
    message: {
      id: `msg-${uuid}`,
      role: 'assistant',
      content: [{ type: 'text', text }],
      stop_reason: stop
    }
  })

export const claudeTurnEnded = (uuid: string, parent: string, second: number) =>
  claudeRow(uuid, parent, second, { type: 'system', subtype: 'turn_duration', durationMs: 1500 })

export const BASE_CLAUDE_ROWS = [
  claudePrompt('u0', null, 0, 'Initial prompt'),
  claudeReply('a0', 'u0', 1, 'Initial reply'),
  claudeTurnEnded('d0', 'a0', 2)
]

const roots: string[] = []
const closers: (() => Promise<void>)[] = []

export async function cleanupClaudeAtRestHarnesses(): Promise<void> {
  for (const close of closers.splice(0)) {
    await close()
  }
  for (const root of roots.splice(0)) {
    await closeTestAgentSessionDatabase(join(root, 'state'))
    await rm(root, { recursive: true, force: true })
  }
}

export async function readJournalItems(journal: {
  history: (input: { direction: 'tail' }) => Promise<{
    result: { ok: true; page: { items: readonly AgentJournalRenderItem[] } } | { ok: false }
  }>
}): Promise<readonly AgentJournalRenderItem[]> {
  const frame = await journal.history({ direction: 'tail' })
  return frame.result.ok ? frame.result.page.items : []
}

export const messageTexts = (items: readonly AgentJournalRenderItem[]): string[] =>
  items.flatMap((item) =>
    item.body.kind === 'message'
      ? item.body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
      : []
  )

export async function setupClaudeAtRestHarness(
  options: {
    sessionId?: string
    rows?: Record<string, unknown>[]
    writeTranscript?: boolean
    transcriptHome?: string
    transcriptCwd?: string
    launchDirectory?: string
    withRunningTurn?: boolean
  } = {}
) {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-at-rest-'))
  roots.push(root)
  const configDir = join(root, 'claude-profile-a')
  const launchDirectory = options.launchDirectory ?? join(root, 'repo-a')
  const bucketDir = join(
    options.transcriptHome ?? configDir,
    'projects',
    encodeClaudeProjectPath(options.transcriptCwd ?? launchDirectory)
  )
  const transcriptPath = join(bucketDir, `${TEST_PROVIDER}.jsonl`)
  if (options.writeTranscript !== false) {
    await mkdir(bucketDir, { recursive: true })
    const rows = options.rows ?? BASE_CLAUDE_ROWS
    await writeFile(transcriptPath, `${rows.map((entry) => JSON.stringify(entry)).join('\n')}\n`)
  }
  const base = claudeRecord('a0', TEST_PROVIDER)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture record for at-rest Claude reconciliation.
  const record = {
    ...base,
    sessionId: options.sessionId ?? 'claude-at-rest-chat',
    launchDirectory,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: configDir },
    lease: {
      ...base.lease,
      claimStatus: 'released',
      ownerProcess: null,
      reservedSpawnToken: null,
      handoffStage: null,
      handoffOperationId: null,
      unreconciled: false
    }
  } as AgentSessionRecord
  const view = agentSessionConversationView(record)
  const journalDatabase = await openTestAgentSessionDatabase(join(root, 'state'))
  const { logger } = recordingStructuredAgentSessionLogger()
  const { journal } = (
    await openStructuredAgentSessionConversationJournal({ journalDatabase, logger }, view, {
      acquisition: true
    })
  ).session
  closers.push(() => journal.close())
  await journal.appendItem(
    { provider: 'claude', sessionId: TEST_PROVIDER, uuid: 'u0' },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Initial prompt' }] },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await journal.appendItem(
    { provider: 'claude', sessionId: TEST_PROVIDER, uuid: 'a0' },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Initial reply' }] },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  if (options.withRunningTurn) {
    await journal.appendItem(
      { provider: 'orca', clientMessageId: 'turn-running' },
      { kind: 'turn', turnId: 't-running', state: 'running', startedAt: TEST_NOW + 5_000 },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  }
  return { root, configDir, launchDirectory, bucketDir, transcriptPath, view, journal, logger }
}
