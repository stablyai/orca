import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { composeWorktreeId } from '../../../../../shared/worktree/id'
import type { AgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { codexProviderHandle } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { codexTurnLifecycleIdentity } from '../../../structured/journal/codex-structured-journal-translation-turns'
import * as dbHarness from '../../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { openStructuredAgentSessionConversationJournal } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { recordingStructuredAgentSessionLogger } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { record as baseCodexRecord } from '../../../../native-chat/agent-session-wire/recovery/testing/structured-agent-session-restart-resume.test-fixture'
import { createCodexAtRestHistoryReconciler } from '../codex-at-rest-history'

export const THREAD = '01a1b0e1-8937-7ba1-87e4-501016bc5f8b'
export const PARENT = '01a1b0e0-8937-7ba1-87e4-501016bc5f8a'
export const NOW = 1_800_000_000_000
const SEC = Math.floor(NOW / 1000)
type Row = Record<string, unknown>

export const ev = (s: number, payload: Row, type = 'event_msg'): Row => ({
  timestamp: new Date(NOW + s * 1000).toISOString(),
  type,
  payload
})
export const meta = (id = THREAD, extra: Row = {}) =>
  ev(0, { id, history_mode: 'paginated', cwd: '/repo', ...extra }, 'session_meta')
export const itemEv = (s: number, turnId: string, item: Row, tid = THREAD) =>
  ev(s, { type: 'item_completed', thread_id: tid, turn_id: turnId, item })
export const resumeTurn = (id: string, s: number, items: Row[]) => ({
  id,
  status: 'completed',
  itemsView: 'full',
  startedAt: SEC + s,
  completedAt: SEC + s + 6,
  items
})
export const msgItems = (id: string, p: string, r?: string, clientId?: string) => [
  { type: 'userMessage', id: `u-${id}`, clientId, content: [{ type: 'text', text: p }] },
  ...(r ? [{ type: 'agentMessage', id: `a-${id}`, text: r }] : [])
]

type TurnOpts = { tid?: string; complete?: boolean; extra?: Row[]; cid?: string }
export function turn(id: string, s: number, p: string, r: string, o: TurnOpts = {}): Row[] {
  const tid = o.tid ?? THREAD
  const started_at = SEC + s
  const u = {
    type: 'UserMessage',
    id: `u-${id}`,
    client_id: o.cid,
    content: [{ type: 'text', text: p }]
  }
  const a = { type: 'AgentMessage', id: `a-${id}`, content: [{ type: 'Text', text: r }] }
  const end = ev(s + 6, {
    type: 'task_complete',
    turn_id: id,
    started_at,
    completed_at: started_at + 6
  })
  return [
    ev(s, { type: 'task_started', turn_id: id, started_at }),
    ev(s, { turn_id: id, cwd: '/repo' }, 'turn_context'),
    itemEv(s + 1, id, u, tid),
    ...(o.extra ?? []),
    ...(r ? [itemEv(s + 5, id, a, tid)] : []),
    ...(o.complete === false ? [] : [end])
  ]
}

export const BASE = [
  meta(),
  ...turn('turn-0', 0, 'Initial prompt', 'Initial reply', { cid: 'orca-turn-0' })
]
export const EXT = [...BASE, ...turn('turn-1', 10, 'Ext prompt', 'Ext reply')]
export const toJsonl = (rows: readonly Row[], start = 0) =>
  `${rows.map((r, i) => JSON.stringify({ ...r, ordinal: start + i })).join('\n')}\n`
export const writeRows = (
  p: string,
  rows: readonly Row[],
  o: { zst?: boolean; start?: number } = {}
) => {
  const data = toJsonl(rows, o.start ?? 0)
  return writeFile(p, o.zst ? zstdCompressSync(Buffer.from(data)) : data)
}

const roots: string[] = []
const closers: (() => Promise<void>)[] = []
export async function cleanup() {
  for (const close of closers.splice(0)) {
    await close()
  }
  for (const root of roots.splice(0)) {
    await dbHarness.closeTestAgentSessionDatabase(join(root, 'state'))
    await rm(root, { recursive: true, force: true })
  }
}

type OpenJournal = Awaited<
  ReturnType<typeof openStructuredAgentSessionConversationJournal>
>['session']['journal']
export const tail = async (j: OpenJournal) => {
  const r = await j.history({ direction: 'tail' })
  return r.result.ok ? r.result.page.items : []
}
export const texts = async (j: OpenJournal) =>
  (await tail(j)).flatMap((i) =>
    i.body.kind === 'message'
      ? i.body.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []))
      : []
  )
export const statuses = async (j: OpenJournal) =>
  (await tail(j)).filter((i) => i.body.kind === 'status').length

const ROOT_OPT = { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE } as const

export async function appendOrcaTurn(
  j: OpenJournal,
  sid: string,
  tid: string,
  u: string,
  a?: string
) {
  const cid = `orca-${tid}`
  const tk = codexTurnLifecycleIdentity(sid, tid)
  const scOpt = {
    fence: 1,
    turnScope: { kind: 'turn' as const, turnItemId: agentJournalItemKey(tk) }
  }
  const msg = (role: 'user' | 'assistant', text: string) => ({
    kind: 'message' as const,
    role,
    blocks: [{ type: 'text' as const, text }]
  })
  await j.appendItem(
    tk,
    {
      kind: 'turn',
      turnId: tid,
      state: 'completed',
      outcome: 'success',
      userItemId: `orca:${cid}`
    },
    ROOT_OPT
  )
  await j.appendItem({ provider: 'orca', clientMessageId: cid }, msg('user', u), scOpt)
  if (a !== undefined) {
    await j.appendItem(
      { provider: 'codex', threadId: THREAD, turnId: tid, ordinal: 1 },
      msg('assistant', a),
      scOpt
    )
  }
}

type SetupOpts = {
  sid?: string
  rows?: Row[]
  write?: boolean
  zst?: boolean
  running?: boolean
  noAns?: boolean
  rewind?: AgentSessionRecord['rewind']
}
export async function setup(o: SetupOpts = {}) {
  const root = await mkdtemp(join(tmpdir(), 'orca-codex-at-rest-'))
  roots.push(root)
  const sid = o.sid ?? 'codex-at-rest-chat'
  const home = join(root, 'codex-home')
  const dayDir = join(home, 'sessions', '2026', '12', '15')
  const ext = o.zst ? '.jsonl.zst' : '.jsonl'
  const file = join(dayDir, `rollout-2026-12-15T00-00-00-${THREAD}${ext}`)
  if (o.write !== false) {
    await mkdir(dayDir, { recursive: true })
    await writeRows(file, o.rows ?? BASE, { zst: o.zst })
  }
  const handle = codexProviderHandle(THREAD)
  const base = baseCodexRecord({
    chain: [{ linkId: 'l1', handle, origin: 'created', mintedAtFence: 1, observedAt: NOW }]
  })
  const rec: AgentSessionRecord = {
    ...base,
    sessionId: sid,
    location: { ...base.location, workspaceId: composeWorktreeId('repo', join(root, 'repo')) },
    accountHome: { variable: 'CODEX_HOME', path: home },
    ...(o.rewind && { rewind: o.rewind })
  }
  const view = agentSessionConversationView(rec)
  const journalDatabase = await dbHarness.openTestAgentSessionDatabase(join(root, 'state'))
  const { logger } = recordingStructuredAgentSessionLogger()
  const { journal } = (
    await openStructuredAgentSessionConversationJournal({ journalDatabase, logger }, view, {
      acquisition: true
    })
  ).session
  closers.push(() => journal.close())
  const initReply = o.noAns ? undefined : 'Initial reply'
  await appendOrcaTurn(journal, sid, 'turn-0', 'Initial prompt', initReply)
  if (o.running) {
    const id = codexTurnLifecycleIdentity(sid, 'turn-running')
    await journal.appendItem(
      id,
      { kind: 'turn', turnId: 'turn-running', state: 'running', startedAt: NOW + 7_000 },
      ROOT_OPT
    )
  }
  return { root, dayDir, file, view, journal, logger }
}

export type Chat = Awaited<ReturnType<typeof setup>>
export const sync = (c: Chat, r = createCodexAtRestHistoryReconciler(), signal?: AbortSignal) =>
  r.reconcile({ record: c.view, journal: c.journal, logger: c.logger, ...(signal && { signal }) })
