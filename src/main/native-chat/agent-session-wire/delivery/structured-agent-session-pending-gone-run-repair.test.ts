import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import * as jt from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import * as claudeGone from '../../../claude/transcripts/claude-gone-run-catch-up'
import * as codexHomes from '../../../codex/configuration/homes/codex-home-paths'
import { codexProviderHandleLink } from '../../../codex/structured/acquisition/codex-structured-owner-identity'
import * as codexGone from '../../../codex/structured/threads/codex-gone-run-catch-up'
import * as foreignReads from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { readCodexGoneRunRollout } from '../../../foreign-sqlite-readers/readers/codex-gone-run-rollout'
import * as relays from '../../../provider-relay/app-provider-relays'
import * as testDb from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import SyncDatabase from '../../../sqlite/sync-database'
import * as journalFactory from '../../agent-session-journal/store/journal-store-factory'
import { JournalDamageError } from '../../agent-session-journal/replay/journal-open-failure'
import * as resolver from '../../session-file-resolver'
import { openStructuredAgentSessionConversationJournal as openJournal } from '../host/structured-agent-session-conversation-open'
import type { StructuredAgentSessionHostSession as Sess } from '../host/structured-agent-session-host-types'
import { recordingStructuredAgentSessionLogger } from '../host/testing/structured-agent-session-logger.test-fixture'
import * as fx from '../recovery/testing/structured-agent-session-restart-resume.test-fixture'
import { StructuredAgentRegistry } from '../providers/structured-agent-registry'
import type { StructuredAgentSessionAdapter as Ad } from '../providers/structured-agent-session-adapter'
import { claudeAndCodexDeclared } from '../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { rebindKeptStructuredAgentSessionAgent as rebindKept } from '../startup/structured-agent-session-kept-agent'
import { createStructuredAgentSessionPendingGoneRunRepairs as createRepairs } from './structured-agent-session-pending-gone-run-repair'

vi.mock('../../agent-session-journal/store/journal-store-factory', { spy: true })
vi.mock('../../../provider-relay/app-provider-relays', { spy: true })

const { NOW } = fx
const TH = jt.AGENT_JOURNAL_THREAD_SCOPE
const C_PID = '7c0d3c55-1a2b-4c3d-8e9f-0a1b2c3d4e5f'
const X_TID = '12345678-1234-1234-1234-123456789abc'
const X_SUF = `2023/11/14/rollout-2023-11-14T22-13-20-${X_TID}.jsonl`
const DEATH = { kind: 'exit-observed' as const, detail: 'x', observedAt: NOW + 9000, ownerFence: 1 }
const FACT = agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: NOW + 60000 } })
const W = agentSessionFailureWords(FACT, { agentName: 'Claude', surface: 'row' })
const LIM_ST = { kind: 'status' as const, tone: 'warning' as const, ...W }
const P_IDS = { statusItemId: 'st:limit', statusBody: LIM_ST, settlementId: 'settle:limit' }
const PROOF = { kind: 'usage-limit' as const, completedAt: NOW + 5_000, ...P_IDS }
type View = ReturnType<typeof agentSessionConversationView>
const roots: string[] = []
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const fn of cleanups.splice(0)) {
    await fn()
  }
  for (const root of roots.splice(0)) {
    await testDb.closeTestAgentSessionDatabase(join(root, 'state'))
    await rm(root, { recursive: true, force: true })
  }
})
const baseRegs = claudeAndCodexDeclared().registrations()
const agentsOf = (prove: Ad['proveGoneRunUsageLimit'], catchUp?: Ad['catchUpGoneRun']) => {
  const extra = { proveGoneRunUsageLimit: prove, ...(catchUp ? { catchUpGoneRun: catchUp } : {}) }
  return new StructuredAgentRegistry(
    baseRegs.map((r) => ({ definition: r.definition, adapter: { ...r.adapter, ...extra } }))
  )
}
const claudeAgents = () =>
  agentsOf(claudeGone.proveClaudeGoneRunUsageLimit, claudeGone.catchUpClaudeGoneRun)
const incomplete: NonNullable<Ad['catchUpGoneRun']> = async () => 'incomplete'

async function createEnv() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  let clock = NOW + 10_000
  let inSer = 0
  const root = await mkdtemp(join(tmpdir(), 'orca-a2-'))
  roots.push(root)
  const db = await testDb.openTestAgentSessionDatabase(join(root, 'state'))
  const { logger } = recordingStructuredAgentSessionLogger()
  const views = new Map<string, View>()
  const sessions = new Map<string, Sess>()
  type Cb = (ids: readonly string[], tabsChanged: boolean) => void
  const ls = new Set<Cb>()
  const store = {
    getConversation: (id: string) => views.get(id) ?? null,
    getRecord: () => null,
    replacedRuntime: () => undefined,
    usageLimitContinueCancelReceipt: () => undefined,
    onRecordsChanged: (fn: Cb) => (ls.add(fn), () => void ls.delete(fn)),
    setView: (v: View | null, id = v?.sessionId ?? '') => {
      void (v ? views.set(v.sessionId, v) : views.delete(id))
      ls.forEach((fn) => fn([id], false))
    }
  }
  const serialize = async <T>(_id: string, task: () => Promise<T>) => {
    inSer += 1
    try {
      return await task()
    } finally {
      inSer -= 1
    }
  }
  const inF = new Set<Promise<unknown>>()
  const trackStart = <T>(p: Promise<T>) => (inF.add(p), void p.finally(() => inF.delete(p)), p)
  const makeRepairs = (agents: StructuredAgentRegistry) => {
    const deps = { store, journalDatabase: db, logger, agents, now: () => clock }
    const r = createRepairs({ deps, sessions, serialize, trackStart })
    const rec: string[] = []
    r.bindRecovered((id) => rec.push(id))
    return (cleanups.push(async () => r.dispose()), { r, rec })
  }
  const openFg = async (view: View, agents?: StructuredAgentRegistry) => {
    const o = await openJournal({ store, journalDatabase: db, logger, agents }, view)
    return (cleanups.push(() => o.session.journal.close()), o)
  }
  const step = async (ms: number) => {
    clock += ms
    await vi.advanceTimersByTimeAsync(ms)
    while (inF.size > 0) {
      await Promise.allSettled(inF)
    }
  }
  const home = join(root, 'claude')
  const base = { root, home, db, logger, sessions, store, serialize, inSer: () => inSer }
  return { ...base, makeRepairs, openFg, step }
}
const claudeView = (id: string, home: string, fence = 1): View => {
  const b = fx.claudeRecord('a0', C_PID)
  const lease = { ...b.lease, sessionId: id, runtimeFence: fence, deathEvidence: DEATH }
  const accountHome = { variable: 'CLAUDE_CONFIG_DIR' as const, path: home }
  const r = { ...b, sessionId: id, launchDirectory: '/workspace', accountHome, lease }
  return agentSessionConversationView(r)
}
const codexView = (id: string, home: string, fence = 1): View => {
  const link = codexProviderHandleLink({ threadId: X_TID, fence, observedAt: NOW, resumed: false })
  const b = fx.record({ chain: [link] })
  const lease = { ...b.lease, sessionId: id, runtimeFence: fence, deathEvidence: DEATH }
  const accountHome = { variable: 'CODEX_HOME' as const, path: home }
  return agentSessionConversationView({ ...b, sessionId: id, accountHome, lease })
}
type Env = Awaited<ReturnType<typeof createEnv>>
type SeedOpts = { uid?: string; sibling?: string; withStatus?: boolean }
type Body = jt.AgentJournalItemBody
async function seedRoot(env: Env, view: View, turnId: string, opts?: SeedOpts) {
  const uid = opts?.uid ?? agentJournalItemKey({ provider: 'claude', sessionId: C_PID, uuid: 'u1' })
  const deps = { store: env.store, journalDatabase: env.db, logger: env.logger }
  const { session } = await openJournal(deps, view, { acquisition: true })
  const j = session.journal
  const rootId = `turn:${turnId}`
  const f = view.currentFence
  const scope = { kind: 'turn' as const, turnItemId: rootId }
  const at = NOW + 1_000
  const mk0 = { kind: 'item' as const, ownerFence: f }
  const mk = (
    itemId: string,
    body: Body,
    turnScope: typeof scope | typeof TH,
    observedAt = at
  ) => ({ ...mk0, itemId, body, turnScope, observedAt })
  const t0 = { kind: 'turn' as const, turnId, state: 'running' as const, userItemId: uid }
  const uMsg: Body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Go' }] }
  const muts = [mk(uid, uMsg, scope), mk(rootId, { ...t0, requestedAt: at, startedAt: at }, TH)]
  if (opts?.sibling) {
    const sb = { kind: 'turn' as const, turnId: opts.sibling, state: 'running' as const }
    muts.push(mk(`turn:${opts.sibling}`, { ...sb, requestedAt: NOW + 500 }, TH, NOW + 500))
  }
  if (opts?.withStatus) {
    muts.push(mk(`st:${turnId}`, LIM_ST, scope, NOW + 5_000))
  }
  await j.appendLifecycleBatch({ settlementId: `seed:${turnId}`, fence: f, mutations: muts })
  await j.close()
  return rootId
}
const seedClaude = async (env: Env, id: string, turnId: string, opts?: SeedOpts) => {
  const v = claudeView(id, env.home)
  env.store.setView(v)
  return { v, rootId: await seedRoot(env, v, turnId, opts) }
}
const allItems = async (j: Sess['journal']) => {
  const q = { direction: 'before' as const, scope: 'every-agent' as const, limit: 50 }
  const { result } = await j.history(q)
  return result.ok ? result.page.items : []
}
const hasText = async (j: Sess['journal'], s: string) =>
  (await allItems(j)).some((i) => JSON.stringify(i.body).includes(s))
const statusCount = async (j: Sess['journal']) =>
  (await allItems(j)).filter((i) => i.body.kind === 'status').length
const turnOf = async (j: Sess['journal'], id: string) =>
  readAgentJournalTurn((await j.reads.item(id))?.body)
const expectFail = async (j: Sess['journal'], id: string, completedAt: number) =>
  expect(await turnOf(j, id)).toMatchObject({ state: 'completed', outcome: 'failure', completedAt })
async function writeClaudeFile(home: string, limitAt: number, normal = false) {
  const dir = join(home, 'projects', '-workspace')
  await mkdir(dir, { recursive: true })
  const r = (uuid: string, parentUuid: string | null, at: number, extra: object) => {
    const base = { uuid, parentUuid, sessionId: C_PID, isSidechain: false }
    return JSON.stringify({ ...base, timestamp: new Date(at).toISOString(), ...extra })
  }
  const txt = (id: string, text: string, stop_reason: string | null) => {
    const content = [{ type: 'text', text }]
    return { id, role: 'assistant', content, stop_reason }
  }
  const limText = "You've hit your session limit · resets 3am (America/New_York)"
  const msg = { ...txt('m2', limText, 'stop_sequence'), type: 'message', model: '<synthetic>' }
  const limErr = { error: 'rate_limit', isApiErrorMessage: true, apiError: 'usage_limit_reached' }
  const lim = { type: 'assistant', ...limErr, apiErrorStatus: 429, message: msg }
  const un = { type: 'assistant', message: txt('m1', 'UNREL_SENTINEL', null) }
  const ok = { type: 'assistant', message: txt('m1', 'DONE_REPLY', 'end_turn') }
  const tail = normal
    ? [r('a-ok', 'u1', limitAt, ok)]
    : [r('a-un', 'u1', NOW + 2_000, un), r('a-lim', 'a-un', limitAt, lim)]
  const lines = [
    r('u0', null, NOW, { type: 'user', message: { role: 'user', content: 'Hi' } }),
    r('a0', 'u0', NOW + 500, { type: 'assistant', message: txt('m0', 'ok', 'end_turn') }),
    r('u1', 'a0', NOW + 1_000, { type: 'user', message: { role: 'user', content: 'Go' } }),
    ...tail
  ]
  await writeFile(join(dir, `${C_PID}.jsonl`), `${lines.join('\n')}\n`)
}
async function writeCodexFile(home: string, failedAt: number) {
  const p = join(home, 'sessions', X_SUF)
  await mkdir(dirname(p), { recursive: true })
  const ev = (payload: object) =>
    JSON.stringify({ type: 'event_msg', timestamp: new Date(failedAt).toISOString(), payload })
  const primary = { used_percent: 100, resets_at: (failedAt + 60_000) / 1000 }
  const tok = ev({ type: 'token_count', rate_limits: { limit_id: 'codex', primary } })
  const err = { codex_error_info: 'usage_limit_exceeded', message: 'Quota' }
  const end = ev({ type: 'task_complete', turn_id: 'cx-1', error: err })
  await writeFile(p, `${tok}\n${end}\n`)
  const db = new SyncDatabase(join(home, 'state_5.sqlite'))
  db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)')
  db.prepare('INSERT INTO threads VALUES (?, ?)').run(X_TID, p)
  db.close()
}

describe('foreground gone-run pending repair in host memory (Proof #3)', () => {
  it('repairs delayed Claude proof with backoff, coalesced wake, zero adoption SQL, sole-owner tombstone, and no unrelated import', async () => {
    const env = await createEnv()
    const { v, rootId } = await seedClaude(env, 'chat-cl', 'cl-1')
    const resSpy = vi.spyOn(resolver, 'resolveSessionFilePath')
    resSpy.mockRejectedValueOnce(new Error('fs'))
    const agents = claudeAgents()
    const opened = await env.openFg(v, agents)
    const j = opened.session.journal
    expect(opened.pendingGoneRunRepair?.rootItemId).toBe(rootId)
    expect((await turnOf(j, rootId))?.state).toBe('interrupted')
    const pSpy = vi.spyOn(env.db.readers, 'point')
    const { r, rec } = env.makeRepairs(agents)
    env.sessions.set(v.sessionId, opened.session)
    const t0 = vi.getTimerCount()
    r.track(v.sessionId, opened.pendingGoneRunRepair)
    expect([pSpy.mock.calls.length, vi.getTimerCount() - t0]).toEqual([0, 1])
    resSpy.mockRejectedValueOnce(new Error('still-busy'))
    await env.step(10_000)
    const mid = [resSpy.mock.calls.length >= 2, r.hasPending(v.sessionId), rec.length]
    expect(mid).toEqual([true, true, 0])
    const limitAt = NOW + 5_000
    await writeClaudeFile(env.home, limitAt)
    resSpy.mockRestore()
    r.promoteOnReaderSuccess()
    r.promoteOnReaderSuccess()
    await env.step(0)
    expect([r.hasPending(v.sessionId), rec]).toEqual([false, [v.sessionId]])
    await expectFail(j, rootId, limitAt)
    expect((await j.reads.terminalUsageLimitStatus(rootId))?.observedAt).toBe(limitAt)
    expect([await hasText(j, 'UNREL_SENTINEL'), await statusCount(j)]).toEqual([false, 1])
  })

  it('repairs delayed indexed Codex proof while preserving the normal running guard', async () => {
    const env = await createEnv()
    const home = join(env.root, 'codex')
    vi.stubEnv('CODEX_SQLITE_HOME', '')
    vi.spyOn(codexHomes, 'resolveOrcaManagedCodexHomePath').mockReturnValue(join(env.root, 'm'))
    vi.spyOn(codexHomes, 'getSystemCodexHomePath').mockReturnValue(join(env.root, 's'))
    const v = codexView('chat-cx', home)
    env.store.setView(v)
    const rootId = await seedRoot(env, v, 'cx-1', { uid: 'u:cx-1' })
    const wSpy = vi.spyOn(foreignReads, 'readCodexGoneRunRolloutFromWorker')
    wSpy.mockResolvedValueOnce({ status: 'unavailable' })
    const agents = agentsOf(codexGone.proveCodexGoneRunUsageLimit, codexGone.catchUpCodexGoneRun)
    const opened = await env.openFg(v, agents)
    const j = opened.session.journal
    expect(opened.pendingGoneRunRepair?.rootItemId).toBe(rootId)
    const failedAt = NOW + 6_000
    await writeCodexFile(home, failedAt)
    wSpy.mockImplementation((h, s, id) =>
      readCodexGoneRunRollout({ codexHomePath: h, sqliteHomeEnv: s, threadId: id })
    )
    const settled = (await j.reads.item(rootId))!
    const norm = { record: v, journal: j, runningItem: settled, logger: env.logger }
    expect(await codexGone.catchUpCodexGoneRun(norm)).toBeUndefined()
    expect((await turnOf(j, rootId))?.state).toBe('interrupted')
    const { r, rec } = env.makeRepairs(agents)
    env.sessions.set(v.sessionId, opened.session)
    r.track(v.sessionId, opened.pendingGoneRunRepair)
    await env.step(10_000)
    expect([r.hasPending(v.sessionId), rec]).toEqual([false, [v.sessionId]])
    await expectFail(j, rootId, failedAt)
    expect(await statusCount(j)).toBe(1)
  })

  it('handles eviction temp-handle cleanup, remount, uncertain commits, already-committed status, kept-agent forwarding, and fresh host start', async () => {
    const env = await createEnv()
    const { v: vDone } = await seedClaude(env, 'chat-done', 'done-1', { withStatus: true })
    const doneOpen = await env.openFg(vDone)
    const doneTurn = await turnOf(doneOpen.session.journal, 'turn:done-1')
    expect([doneOpen.pendingGoneRunRepair, doneTurn?.outcome]).toEqual([undefined, 'failure'])
    const { v, rootId } = await seedClaude(env, 'chat-evict', 'ev-1')
    const proveSpy = vi.fn()
    const agents = agentsOf(proveSpy, incomplete)
    const opened = await env.openFg(v, agents)
    const openSpy = vi.spyOn(journalFactory, 'openAgentSessionJournal')
    const { r, rec } = env.makeRepairs(agents)
    r.track(v.sessionId, opened.pendingGoneRunRepair)
    proveSpy.mockResolvedValueOnce(PROOF)
    let closedTemp = 0
    openSpy.mockImplementationOnce(async (opts) => {
      expect(opts.recover).toBeUndefined()
      const real = await journalFactory.openAgentSessionJournal(opts)
      const origClose = real.close.bind(real)
      vi.spyOn(real, 'appendLifecycleBatch').mockRejectedValueOnce(new Error('before-write'))
      vi.spyOn(real, 'close').mockImplementation(async () => ((closedTemp += 1), origClose()))
      return real
    })
    await env.step(10_000)
    expect([closedTemp, r.hasPending(v.sessionId)]).toEqual([1, true])
    env.sessions.set(v.sessionId, opened.session)
    const adoptedClose = vi.spyOn(opened.session.journal, 'close')
    const origAppend = opened.session.journal.appendLifecycleBatch.bind(opened.session.journal)
    vi.spyOn(opened.session.journal, 'appendLifecycleBatch').mockImplementationOnce(async (b) => {
      await origAppend(b)
      throw new Error('after-commit')
    })
    proveSpy.mockResolvedValueOnce(PROOF)
    await env.step(20_000)
    const h2 = env.makeRepairs(agents).r.hasPending(v.sessionId)
    const out = [r.hasPending(v.sessionId), rec, adoptedClose.mock.calls.length, h2]
    expect(out).toEqual([false, [v.sessionId], 0, false])
    expect((await turnOf(opened.session.journal, rootId))?.state).toBe('completed')
    const { v: vK } = await seedClaude(env, 'chat-kept', 'kept-1')
    const base = { store: env.store, journalDatabase: env.db, logger: env.logger }
    const oK = await openJournal(base, vK, { acquisition: true })
    cleanups.push(() => oK.session.journal.close())
    env.sessions.set(vK.sessionId, oK.session)
    const trk = vi.fn()
    const deps = { ...base, agents }
    const s = { sessions: env.sessions, serialize: env.serialize, trackPendingGoneRunRepair: trk }
    const refusal = { code: 'agent_session_conflict' as const, message: 'gone' }
    const refuse = async () => ({ ok: false as const, refusal })
    const open = async () => oK.session
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies the context fields rebindKept reads.
    const ctx = { deps, ...s } as unknown as Parameters<typeof rebindKept>[1]
    const rb = await rebindKept(open, ctx, vK.sessionId, refuse)
    const trkRes = [rb, trk.mock.calls[0]?.[0], trk.mock.calls[0]?.[1]?.rootItemId]
    expect(trkRes).toEqual(['gone', vK.sessionId, 'turn:kept-1'])
  })

  it('preserves shared stop notices and cancels on Stop, queued send, rewind, authority change, deletion, no-match, damage, and disposal', async () => {
    const env = await createEnv()
    type Prove = NonNullable<Ad['proveGoneRunUsageLimit']>
    const track = async (id: string, p: Prove, sib?: string) => {
      const { v } = await seedClaude(env, id, id, sib ? { sibling: sib } : undefined)
      const ag = agentsOf(p, incomplete)
      const o = await env.openFg(v, ag)
      env.sessions.set(id, o.session)
      const { r } = env.makeRepairs(ag)
      return (r.track(id, o.pendingGoneRunRepair), { v, o, r })
    }
    const sib = await track('chat-sib', async () => PROOF, 'sib-2')
    const stopC = await track('chat-stop', async () => PROOF)
    const stopEv = { reason: 'user-stop' as const, turnId: 'chat-stop', caller: 'client' }
    await stopC.o.session.journal.acceptStop({ event: stopEv, fence: 1, liveTurnId: null })
    const qC = await track('chat-q', async () => PROOF)
    vi.spyOn(qC.o.session.journal.queuedMessages, 'waitingCount').mockReturnValue(1)
    qC.r.onCommit('chat-q', qC.o.session.journal)
    const rwC = await track('chat-rw', async () => PROOF)
    const rw0 = { operationId: 'rw1', callerKey: 'c', itemId: 'turn:chat-rw', expectedEpoch: '1' }
    env.store.setView({ ...rwC.v, rewind: { ...rw0, phase: 'prepared' as const } })
    const fenceC = await track('chat-fence', async () => PROOF)
    env.store.setView(claudeView('chat-fence', env.home, 2))
    const delC = await track('chat-del', async () => PROOF)
    env.store.setView(null, 'chat-del')
    const missC = await track('chat-miss', async () => ({ kind: 'no-match' }))
    const dmgC = await track('chat-dmg', () => Promise.reject(new JournalDamageError('corrupt')))
    const dispC = await track('chat-disp', async () => PROOF)
    dispC.r.dispose()
    const cancelled = [stopC, qC, rwC, fenceC, delC, missC, dmgC, dispC]
    await env.step(10_000)
    const sibRes = [sib.r.hasPending('chat-sib'), await statusCount(sib.o.session.journal)]
    expect(sibRes).toEqual([false, 2])
    for (const c of cancelled) {
      const st = (await turnOf(c.o.session.journal, `turn:${c.v.sessionId}`))?.state
      expect([c.r.hasPending(c.v.sessionId), st]).toEqual([false, 'interrupted'])
    }
    expect((await stopC.o.session.journal.reads.latestStop())?.event.reason).toBe('user-stop')
  })

  it('scales O(1) timers with zero extra adoption SQL and zero empty-tick work across N=10 and 10N=100', async () => {
    const env = await createEnv()
    const pSpy = vi.spyOn(env.db.readers, 'point')
    const proveSpy = vi.fn().mockResolvedValue({ kind: 'no-match' as const })
    const { r } = env.makeRepairs(agentsOf(proveSpy))
    const failureTextContext = { agentName: 'Claude', surface: 'row' as const }
    const b0 = { epoch: '1', sequence: 1 }
    const a0 = { epoch: '1', sequence: 3 }
    const fakeEv = (id: string) => {
      const opts = { sessionId: id, deathEvidence: DEATH, replaced: undefined, failureTextContext }
      const ids = { sessionId: id, epoch: '1', rootItemId: `turn:${id}`, turnId: id }
      const settle = { before: b0, after: a0, count: 2, opts }
      return { ...ids, userItemId: `u:${id}`, began: NOW, authorityKey: 'k', settle }
    }
    for (const n of [10, 100]) {
      pSpy.mockClear()
      const before = vi.getTimerCount()
      for (let i = 0; i < n; i++) {
        r.track(`s-${n}-${i}`, fakeEv(`s-${n}-${i}`))
      }
      expect([pSpy.mock.calls.length, vi.getTimerCount() - before]).toEqual([0, 1])
      for (let i = 0; i < n; i++) {
        r.cancel(`s-${n}-${i}`)
      }
      expect(vi.getTimerCount() - before).toBe(0)
    }
    pSpy.mockClear()
    proveSpy.mockClear()
    const tSpy = vi.spyOn(globalThis, 'setTimeout')
    await env.step(600_000)
    const cnt = [pSpy.mock.calls.length, proveSpy.mock.calls.length, tSpy.mock.calls.length]
    expect(cnt).toEqual([0, 0, 0])
  })

  it('recovers end_turn after transient first runningTurn failure, retries unknown relay liveness outside serialize, and drops kept', async () => {
    const env = await createEnv()
    const { v, rootId } = await seedClaude(env, 'chat-f1', 'f1-1')
    await writeClaudeFile(env.home, NOW + 5_000, true)
    const agents = claudeAgents()
    const openSpy = vi.spyOn(journalFactory, 'openAgentSessionJournal')
    const failReads = (n: number) =>
      openSpy.mockImplementationOnce(async (opts) => {
        const real = await journalFactory.openAgentSessionJournal(opts)
        const s = vi.spyOn(real.reads, 'runningTurn')
        for (let i = 0; i < n; i++) {
          s.mockRejectedValueOnce(new Error('transient-read'))
        }
        return real
      })
    failReads(1)
    const o1 = await env.openFg(v, agents)
    const t1 = await turnOf(o1.session.journal, rootId)
    const r1 = [o1.pendingGoneRunRepair, t1?.state, t1?.outcome]
    expect(r1).toEqual([undefined, 'completed', 'success'])
    expect(await hasText(o1.session.journal, 'DONE_REPLY')).toBe(true)
    const { v: vFail, rootId: rFail } = await seedClaude(env, 'chat-f1-both', 'f1-2')
    failReads(2)
    const o2 = await env.openFg(vFail, agents)
    expect([o2.incomplete, o2.pendingGoneRunRepair]).toEqual([true, undefined])
    expect((await turnOf(o2.session.journal, rFail))?.state).toBe('running')
    const { v: vInc, rootId: rInc } = await seedClaude(env, 'chat-f1-inc', 'f1-3')
    failReads(1)
    const proveSpy = vi.fn().mockResolvedValue(PROOF)
    const agInc = agentsOf(proveSpy, incomplete)
    const o3 = await env.openFg(vInc, agInc)
    expect(o3.pendingGoneRunRepair?.rootItemId).toBe(rInc)
    env.sessions.set(vInc.sessionId, o3.session)
    const verdicts: ('unknown' | 'gone' | 'kept')[] = ['unknown', 'gone', 'kept']
    let asks = 0
    vi.spyOn(relays, 'providerRelayRunLiveness').mockImplementation(async (_rec, o) => {
      if (!o?.observe) {
        return 'gone'
      }
      return ((asks += 1), expect(env.inSer()).toBe(0), verdicts.shift()!)
    })
    const { r, rec } = env.makeRepairs(agInc)
    r.track(vInc.sessionId, o3.pendingGoneRunRepair)
    await env.step(10_000)
    expect([r.hasPending(vInc.sessionId), proveSpy.mock.calls.length, asks]).toEqual([true, 0, 1])
    await env.step(20_000)
    expect([r.hasPending(vInc.sessionId), rec, asks]).toEqual([false, [vInc.sessionId], 2])
    expect((await turnOf(o3.session.journal, rInc))?.outcome).toBe('failure')
    const { v: vK } = await seedClaude(env, 'chat-f2-kept', 'f2-k')
    const oK = await env.openFg(vK, agInc)
    env.sessions.set(vK.sessionId, oK.session)
    r.track(vK.sessionId, oK.pendingGoneRunRepair)
    await env.step(10_000)
    const stK = (await turnOf(oK.session.journal, 'turn:f2-k'))?.state
    expect([r.hasPending(vK.sessionId), stK]).toEqual([false, 'interrupted'])
  })
})
