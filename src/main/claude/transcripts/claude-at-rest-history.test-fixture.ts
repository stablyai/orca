import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { composeWorktreeId } from '../../../shared/worktree/id'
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
const at = (s: number) => new Date(TEST_NOW + s * 1000).toISOString()
export const claudeRow = (
  u: string,
  p: string | null,
  s: number,
  rest: Record<string, unknown>
) => ({
  uuid: u,
  parentUuid: p,
  sessionId: TEST_PROVIDER,
  isSidechain: false,
  timestamp: at(s),
  ...rest
})
export const claudePrompt = (u: string, p: string | null, s: number, text: string) =>
  claudeRow(u, p, s, { type: 'user', message: { role: 'user', content: text } })
export const claudeReply = (
  u: string,
  p: string,
  s: number,
  text: string,
  stop: string | null = 'end_turn'
) =>
  claudeRow(u, p, s, {
    type: 'assistant',
    message: {
      id: `msg-${u}`,
      role: 'assistant',
      content: [{ type: 'text', text }],
      stop_reason: stop
    }
  })
export const claudeRepeatedReply = (uuid: string, parent: string, time: number, text: string) => ({
  ...claudeReply('a0', parent, time, text),
  uuid,
  apiBlockIndex: 0
})
export const claudeTurn = (id: string, p: string | null, s: number, u: string, a: string) => [
  claudePrompt(`u${id}`, p, s, u),
  claudeReply(`a${id}`, `u${id}`, s + 1, a),
  claudeRow(`d${id}`, `a${id}`, s + 2, {
    type: 'system',
    subtype: 'turn_duration',
    durationMs: 1500
  })
]
export const BASE_CLAUDE_ROWS = claudeTurn('0', null, 0, 'Initial prompt', 'Initial reply')
export const writeClaudeRows = (filePath: string, rows: readonly Record<string, unknown>[]) =>
  writeFile(filePath, `${rows.map((entry) => JSON.stringify(entry)).join('\n')}\n`)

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

type TailJournal = {
  history: (input: { direction: 'tail' }) => Promise<{
    result: { ok: true; page: { items: readonly AgentJournalRenderItem[] } } | { ok: false }
  }>
}
const tailItems = async (j: TailJournal) => {
  const frame = await j.history({ direction: 'tail' })
  return frame.result.ok ? frame.result.page.items : []
}
export const readTexts = async (j: TailJournal): Promise<string[]> =>
  (await tailItems(j)).flatMap((item) =>
    item.body.kind === 'message'
      ? item.body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
      : []
  )
export const countStatuses = async (j: TailJournal): Promise<number> =>
  (await tailItems(j)).filter((i) => i.body.kind === 'status').length

export async function setupClaudeAtRestHarness(
  options: {
    sessionId?: string
    rows?: Record<string, unknown>[]
    writeTranscript?: boolean
    transcriptHome?: string
    transcriptCwd?: string
    launchDirectory?: string
    unpinned?: boolean
    withRunningTurn?: boolean
    initialReplyUuid?: string
    rewind?: AgentSessionRecord['rewind']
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
    await writeClaudeRows(transcriptPath, options.rows ?? BASE_CLAUDE_ROWS)
  }
  const base = claudeRecord('a0', TEST_PROVIDER)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture record for at-rest Claude reconciliation.
  const record = {
    ...base,
    sessionId: options.sessionId ?? 'claude-at-rest-chat',
    location: { ...base.location, workspaceId: composeWorktreeId('repo', launchDirectory) },
    launchDirectory: options.unpinned ? undefined : launchDirectory,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: configDir },
    ...(options.rewind ? { rewind: options.rewind } : {}),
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
  const opts = { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  for (const [uuid, role, text] of [
    ['u0', 'user', 'Initial prompt'],
    [options.initialReplyUuid ?? 'a0', 'assistant', 'Initial reply']
  ] as const) {
    await journal.appendItem(
      { provider: 'claude', sessionId: TEST_PROVIDER, uuid },
      { kind: 'message', role, blocks: [{ type: 'text', text }] },
      opts
    )
  }
  if (options.withRunningTurn) {
    await journal.appendItem(
      { provider: 'orca', clientMessageId: 'turn-running' },
      { kind: 'turn', turnId: 't-running', state: 'running', startedAt: TEST_NOW + 5_000 },
      opts
    )
  }
  return {
    root,
    configDir,
    launchDirectory,
    bucketDir,
    transcriptPath,
    record,
    view,
    journal,
    logger
  }
}
