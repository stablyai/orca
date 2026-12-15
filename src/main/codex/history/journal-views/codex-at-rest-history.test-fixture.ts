import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { codexTurnLifecycleIdentity } from '../../structured/journal/codex-structured-journal-translation-turns'
import * as dbHarness from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { openStructuredAgentSessionConversationJournal } from '../../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { recordingStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { record as baseCodexRecord } from '../../../native-chat/agent-session-wire/recovery/testing/structured-agent-session-restart-resume.test-fixture'

export const TEST_THREAD = '01a1b0e1-8937-7ba1-87e4-501016bc5f8b'
export const TEST_PARENT = '01a1b0e0-8937-7ba1-87e4-501016bc5f8a'
export const TEST_NOW = 1_800_000_000_000
const TEST_SEC = Math.floor(TEST_NOW / 1000)

export const evRow = (s: number, payload: Record<string, unknown>, type = 'event_msg') => ({
  timestamp: new Date(TEST_NOW + s * 1000).toISOString(),
  type,
  payload
})
export const metaRow = (id = TEST_THREAD, extra: Record<string, unknown> = {}) =>
  evRow(0, { id, history_mode: 'paginated', cwd: '/repo', ...extra }, 'session_meta')
export const itemEv = (
  s: number,
  turnId: string,
  item: Record<string, unknown>,
  threadId = TEST_THREAD
) => evRow(s, { type: 'item_completed', thread_id: threadId, turn_id: turnId, item })
export const resumeTurn = (id: string, s: number, items: Record<string, unknown>[]) => ({
  id,
  status: 'completed',
  itemsView: 'full',
  startedAt: TEST_SEC + s,
  completedAt: TEST_SEC + s + 6,
  items
})
export const msgItems = (id: string, prompt: string, reply?: string, clientId?: string) => [
  {
    type: 'userMessage',
    id: `u-${id}`,
    ...(clientId ? { clientId } : {}),
    content: [{ type: 'text', text: prompt }]
  },
  ...(reply ? [{ type: 'agentMessage', id: `a-${id}`, text: reply }] : [])
]

export function codexTurnRows(
  turnId: string,
  s: number,
  prompt: string,
  reply: string,
  opts: {
    threadId?: string
    complete?: boolean
    extra?: Record<string, unknown>[]
    clientId?: string
  } = {}
): Record<string, unknown>[] {
  const tid = opts.threadId ?? TEST_THREAD
  const started_at = TEST_SEC + s
  const u = {
    type: 'UserMessage',
    id: `u-${turnId}`,
    ...(opts.clientId ? { client_id: opts.clientId } : {}),
    content: [{ type: 'text', text: prompt }]
  }
  const a = { type: 'AgentMessage', id: `a-${turnId}`, content: [{ type: 'Text', text: reply }] }
  return [
    evRow(s, { type: 'task_started', turn_id: turnId, started_at }),
    evRow(s, { turn_id: turnId, cwd: '/repo' }, 'turn_context'),
    itemEv(s + 1, turnId, u, tid),
    ...(opts.extra ?? []),
    ...(reply ? [itemEv(s + 5, turnId, a, tid)] : []),
    ...(opts.complete === false
      ? []
      : [
          evRow(s + 6, {
            type: 'task_complete',
            turn_id: turnId,
            started_at,
            completed_at: started_at + 6
          })
        ])
  ]
}

export const BASE_ROWS = [
  metaRow(),
  ...codexTurnRows('turn-0', 0, 'Initial prompt', 'Initial reply', { clientId: 'orca-turn-0' })
]
export const serializeRows = (rows: readonly Record<string, unknown>[], start = 0) =>
  `${rows.map((r, i) => JSON.stringify({ ...r, ordinal: start + i })).join('\n')}\n`
export async function writeRows(
  filePath: string,
  rows: readonly Record<string, unknown>[],
  opts: { compressed?: boolean; start?: number } = {}
) {
  const data = serializeRows(rows, opts.start ?? 0)
  await writeFile(filePath, opts.compressed ? zstdCompressSync(Buffer.from(data)) : data)
  return data
}

const roots: string[] = []
const closers: (() => Promise<void>)[] = []
export async function cleanupHarnesses() {
  for (const close of closers.splice(0)) {
    await close()
  }
  for (const root of roots.splice(0)) {
    await dbHarness.closeTestAgentSessionDatabase(join(root, 'state'))
    await rm(root, { recursive: true, force: true })
  }
}

type TailJournal = {
  history: (i: { direction: 'tail' }) => Promise<{
    result: { ok: true; page: { items: readonly AgentJournalRenderItem[] } } | { ok: false }
  }>
}
export const tailItems = async (j: TailJournal) => {
  const r = await j.history({ direction: 'tail' })
  return r.result.ok ? r.result.page.items : []
}
export const readTexts = async (j: TailJournal) =>
  (await tailItems(j)).flatMap((i) =>
    i.body.kind === 'message'
      ? i.body.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []))
      : []
  )
export const countStatuses = async (j: TailJournal) =>
  (await tailItems(j)).filter((i) => i.body.kind === 'status').length

type OpenJournal = Awaited<
  ReturnType<typeof openStructuredAgentSessionConversationJournal>
>['session']['journal']
export async function appendOrcaTurn(
  j: OpenJournal,
  sid: string,
  tid: string,
  u: string,
  a: string
) {
  const cid = `orca-${tid}`
  const tk = codexTurnLifecycleIdentity(sid, tid)
  const sc = { kind: 'turn' as const, turnItemId: agentJournalItemKey(tk) }
  await j.appendItem(
    tk,
    {
      kind: 'turn',
      turnId: tid,
      state: 'completed',
      outcome: 'success',
      userItemId: `orca:${cid}`
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await j.appendItem(
    { provider: 'orca', clientMessageId: cid },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: u }] },
    { fence: 1, turnScope: sc }
  )
  await j.appendItem(
    { provider: 'codex', threadId: TEST_THREAD, turnId: tid, ordinal: 1 },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: a }] },
    { fence: 1, turnScope: sc }
  )
}

export async function setupHarness(
  opts: {
    sessionId?: string
    rows?: Record<string, unknown>[]
    writeTranscript?: boolean
    compressed?: boolean
    withRunningTurn?: boolean
    rewind?: AgentSessionRecord['rewind']
  } = {}
) {
  const root = await mkdtemp(join(tmpdir(), 'orca-codex-at-rest-'))
  roots.push(root)
  const sessionId = opts.sessionId ?? 'codex-at-rest-chat'
  const codexHome = join(root, 'codex-home')
  const dayDir = join(codexHome, 'sessions', '2026', '12', '15')
  const ext = opts.compressed ? '.jsonl.zst' : '.jsonl'
  const transcriptPath = join(dayDir, `rollout-2026-12-15T00-00-00-${TEST_THREAD}${ext}`)
  if (opts.writeTranscript !== false) {
    await mkdir(dayDir, { recursive: true })
    await writeRows(transcriptPath, opts.rows ?? BASE_ROWS, { compressed: opts.compressed })
  }
  const base = baseCodexRecord({
    chain: [
      {
        linkId: 'link-1',
        handle: codexProviderHandle(TEST_THREAD),
        origin: 'created',
        mintedAtFence: 1,
        observedAt: TEST_NOW
      }
    ]
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture record for at-rest Codex reconciliation.
  const view = agentSessionConversationView({
    ...base,
    sessionId,
    location: { ...base.location, workspaceId: composeWorktreeId('repo', join(root, 'repo')) },
    accountHome: { variable: 'CODEX_HOME', path: codexHome },
    ...(opts.rewind ? { rewind: opts.rewind } : {}),
    lease: {
      ...base.lease,
      claimStatus: 'released',
      ownerProcess: null,
      reservedSpawnToken: null,
      handoffStage: null,
      handoffOperationId: null,
      unreconciled: false
    }
  } as AgentSessionRecord)
  const journalDatabase = await dbHarness.openTestAgentSessionDatabase(join(root, 'state'))
  const { logger } = recordingStructuredAgentSessionLogger()
  const { journal } = (
    await openStructuredAgentSessionConversationJournal({ journalDatabase, logger }, view, {
      acquisition: true
    })
  ).session
  closers.push(() => journal.close())
  await appendOrcaTurn(journal, sessionId, 'turn-0', 'Initial prompt', 'Initial reply')
  if (opts.withRunningTurn) {
    await journal.appendItem(
      codexTurnLifecycleIdentity(sessionId, 'turn-running'),
      { kind: 'turn', turnId: 'turn-running', state: 'running', startedAt: TEST_NOW + 7_000 },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  }
  return { root, dayDir, transcriptPath, view, journal, logger }
}
