import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE as TH,
  type AgentJournalItemBody
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import * as claudeGone from '../../../claude/transcripts/claude-gone-run-catch-up'
import * as codexHomes from '../../../codex/configuration/homes/codex-home-paths'
import { codexProviderHandleLink } from '../../../codex/structured/acquisition/codex-structured-owner-identity'
import * as codexGone from '../../../codex/structured/threads/codex-gone-run-catch-up'
import * as foreignReads from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { readCodexGoneRunRollout } from '../../../foreign-sqlite-readers/readers/codex-gone-run-rollout'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import SyncDatabase from '../../../sqlite/sync-database'
import * as journalFactory from '../../agent-session-journal/journal-store-factory'
import { JournalDamageError } from '../../agent-session-journal/replay/journal-open-failure'
import * as resolver from '../../session-file-resolver'
import {
  openStructuredAgentSessionConversationJournal,
  settleGoneStructuredAgentSessionGeneration
} from '../host/structured-agent-session-conversation-open'
import type { StructuredAgentSessionHostSession as Sess } from '../host/structured-agent-session-host-types'
import { recordingStructuredAgentSessionLogger } from '../host/testing/structured-agent-session-logger.test-fixture'
import {
  claudeRecord,
  NOW,
  record as codexBase
} from '../recovery/testing/structured-agent-session-restart-resume.test-fixture'
import { StructuredAgentRegistry } from '../providers/structured-agent-registry'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import { claudeAndCodexDeclared } from '../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { createStructuredAgentSessionPendingGoneRunRepairs } from './structured-agent-session-pending-gone-run-repair'

vi.mock('../../agent-session-journal/journal-store-factory', { spy: true })

const C_PID = '7c0d3c55-1a2b-4c3d-8e9f-0a1b2c3d4e5f'
const X_TID = '12345678-1234-1234-1234-123456789abc'
const X_SUF = `2023/11/14/rollout-2023-11-14T22-13-20-${X_TID}.jsonl`
const DEATH = {
  kind: 'exit-observed' as const,
  detail: 'x',
  observedAt: NOW + 9_000,
  ownerFence: 1
}
const FACT = agentSessionFailureFact('usageLimitReached', {
  usageLimit: { resetsAt: NOW + 60_000 }
})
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
    await closeTestAgentSessionDatabase(join(root, 'state'))
    await rm(root, { recursive: true, force: true })
  }
})
type Ad = StructuredAgentSessionAdapter
const baseRegs = claudeAndCodexDeclared().registrations()
const agentsOf = (prove: Ad['proveGoneRunUsageLimit'], catchUp?: Ad['catchUpGoneRun']) => {
  const extra = { proveGoneRunUsageLimit: prove, ...(catchUp ? { catchUpGoneRun: catchUp } : {}) }
  return new StructuredAgentRegistry(
    baseRegs.map((r) => ({ definition: r.definition, adapter: { ...r.adapter, ...extra } }))
  )
}
const incomplete: NonNullable<Ad['catchUpGoneRun']> = async () => 'incomplete'

async function createEnv() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  let clock = NOW + 10_000
  const root = await mkdtemp(join(tmpdir(), 'orca-a2-'))
  roots.push(root)
  const db = await openTestAgentSessionDatabase(join(root, 'state'))
  const { logger } = recordingStructuredAgentSessionLogger()
  const views = new Map<string, View>()
  const sessions = new Map<string, Sess>()
  const ls = new Set<(ids: readonly string[], tabsChanged: boolean) => void>()
  const store = {
    getConversation: (id: string) => views.get(id) ?? null,
    replacedRuntime: () => undefined,
    usageLimitContinueCancelReceipt: () => undefined,
    onRecordsChanged: (fn: (ids: readonly string[], tabsChanged: boolean) => void) => (
      ls.add(fn),
      () => void ls.delete(fn)
    ),
    setView: (v: View | null, id = v?.sessionId ?? '') => {
      void (v ? views.set(v.sessionId, v) : views.delete(id))
      ls.forEach((fn) => fn([id], false))
    }
  }
  const serialize = async <T>(_id: string, task: () => Promise<T>) => task()
  const inFlight = new Set<Promise<unknown>>()
  const trackStart = <T>(p: Promise<T>) => {
    inFlight.add(p)
    void p.finally(() => inFlight.delete(p))
    return p
  }
  const makeRepairs = (agents: StructuredAgentRegistry) => {
    const deps = { store, journalDatabase: db, logger, agents, now: () => clock }
    const r = createStructuredAgentSessionPendingGoneRunRepairs({
      deps,
      sessions,
      serialize,
      trackStart
    })
    return (cleanups.push(async () => r.dispose()), r)
  }
  const openFg = async (view: View, agents?: StructuredAgentRegistry) => {
    const deps = { store, journalDatabase: db, logger, agents }
    const o = await openStructuredAgentSessionConversationJournal(deps, view)
    return (cleanups.push(() => o.session.journal.close()), o)
  }
  const step = async (ms: number) => {
    clock += ms
    await vi.advanceTimersByTimeAsync(ms)
    while (inFlight.size > 0) {
      await Promise.allSettled(inFlight)
    }
  }
  return { root, db, logger, sessions, store, makeRepairs, openFg, step }
}
const claudeView = (id: string, home: string, fence = 1): View => {
  const b = claudeRecord('a0', C_PID)
  const lease = { ...b.lease, sessionId: id, runtimeFence: fence, deathEvidence: DEATH }
  const accountHome = { variable: 'CLAUDE_CONFIG_DIR' as const, path: home }
  const rec = { ...b, sessionId: id, launchDirectory: '/workspace', accountHome, lease }
  return agentSessionConversationView(rec)
}
const codexView = (id: string, home: string, fence = 1): View => {
  const b = codexBase({
    chain: [codexProviderHandleLink({ threadId: X_TID, fence, observedAt: NOW, resumed: false })]
  })
  const lease = { ...b.lease, sessionId: id, runtimeFence: fence, deathEvidence: DEATH }
  const accountHome = { variable: 'CODEX_HOME' as const, path: home }
  return agentSessionConversationView({ ...b, sessionId: id, accountHome, lease })
}
async function seedRoot(
  env: Awaited<ReturnType<typeof createEnv>>,
  view: View,
  turnId: string,
  opts?: { uid?: string; sibling?: string; withStatus?: boolean }
) {
  const uid = opts?.uid ?? agentJournalItemKey({ provider: 'claude', sessionId: C_PID, uuid: 'u1' })
  const deps = { store: env.store, journalDatabase: env.db, logger: env.logger }
  const { session } = await openStructuredAgentSessionConversationJournal(deps, view, {
    acquisition: true
  })
  const j = session.journal
  const rootId = `turn:${turnId}`
  const f = view.currentFence
  const scope = { kind: 'turn' as const, turnItemId: rootId }
  const at = NOW + 1_000
  const mk = (id: string, body: AgentJournalItemBody, ts: typeof scope | typeof TH, at0 = at) => ({
    kind: 'item' as const,
    itemId: id,
    body,
    turnScope: ts,
    observedAt: at0,
    ownerFence: f
  })
  const tBase = { kind: 'turn' as const, turnId, state: 'running' as const, userItemId: uid }
  const tBody: AgentJournalItemBody = { ...tBase, requestedAt: at, startedAt: at }
  const uMsg: AgentJournalItemBody = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Go' }]
  }
  const muts = [mk(uid, uMsg, scope), mk(rootId, tBody, TH)]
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
const allItems = async (j: Sess['journal']) => {
  const q = { direction: 'before' as const, scope: 'every-agent' as const, limit: 50 }
  const { result } = await j.history(q)
  return result.ok ? result.page.items : []
}
const statusCount = async (j: Sess['journal']) =>
  (await allItems(j)).filter((i) => i.body.kind === 'status').length
const turnOf = async (j: Sess['journal'], id: string) =>
  readAgentJournalTurn((await j.reads.item(id))?.body)
async function writeClaudeFile(home: string, limitAt: number) {
  const dir = join(home, 'projects', '-workspace')
  await mkdir(dir, { recursive: true })
  const r = (uuid: string, parentUuid: string | null, at: number, extra: object) => {
    const base = { uuid, parentUuid, sessionId: C_PID, isSidechain: false }
    return JSON.stringify({ ...base, timestamp: new Date(at).toISOString(), ...extra })
  }
  const txt = (id: string, text: string, sr: string | null) => ({
    id,
    role: 'assistant',
    content: [{ type: 'text', text }],
    stop_reason: sr
  })
  const limText = "You've hit your session limit · resets 3am (America/New_York)"
  const msg = { ...txt('m2', limText, 'stop_sequence'), type: 'message', model: '<synthetic>' }
  const limErr = { error: 'rate_limit', isApiErrorMessage: true, apiError: 'usage_limit_reached' }
  const lim = { type: 'assistant', ...limErr, apiErrorStatus: 429, message: msg }
  const lines = [
    r('u0', null, NOW, { type: 'user', message: { role: 'user', content: 'Hi' } }),
    r('a0', 'u0', NOW + 500, { type: 'assistant', message: txt('m0', 'ok', 'end_turn') }),
    r('u1', 'a0', NOW + 1_000, { type: 'user', message: { role: 'user', content: 'Go' } }),
    r('a-un', 'u1', NOW + 2_000, { type: 'assistant', message: txt('m1', 'UNREL_SENTINEL', null) }),
    r('a-lim', 'a-un', limitAt, lim)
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
    const home = join(env.root, 'claude')
    const view = claudeView('chat-cl', home)
    env.store.setView(view)
    const rootId = await seedRoot(env, view, 'cl-1')
    const resSpy = vi.spyOn(resolver, 'resolveSessionFilePath')
    resSpy.mockRejectedValueOnce(new Error('fs'))
    const agents = agentsOf(
      claudeGone.proveClaudeGoneRunUsageLimit,
      claudeGone.catchUpClaudeGoneRun
    )
    const opened = await env.openFg(view, agents)
    expect(opened.pendingGoneRunRepair?.rootItemId).toBe(rootId)
    expect((await turnOf(opened.session.journal, rootId))?.state).toBe('interrupted')
    const pointSpy = vi.spyOn(env.db.readers, 'point')
    const recovered: string[] = []
    const repairs = env.makeRepairs(agents)
    repairs.bindRecovered((id) => recovered.push(id))
    env.sessions.set(view.sessionId, opened.session)
    const t0 = vi.getTimerCount()
    repairs.track(view.sessionId, opened.pendingGoneRunRepair)
    expect([pointSpy.mock.calls.length, vi.getTimerCount() - t0]).toEqual([0, 1])
    resSpy.mockRejectedValueOnce(new Error('still-busy'))
    await env.step(10_000)
    expect([
      resSpy.mock.calls.length >= 2,
      repairs.hasPending(view.sessionId),
      recovered.length
    ]).toEqual([true, true, 0])
    const limitAt = NOW + 5_000
    await writeClaudeFile(home, limitAt)
    resSpy.mockRestore()
    repairs.promoteOnReaderSuccess()
    repairs.promoteOnReaderSuccess()
    await env.step(0)
    expect([repairs.hasPending(view.sessionId), recovered]).toEqual([false, [view.sessionId]])
    const t = await turnOf(opened.session.journal, rootId)
    expect(t).toMatchObject({ state: 'completed', outcome: 'failure', completedAt: limitAt })
    const st = await opened.session.journal.reads.terminalUsageLimitStatus(rootId)
    expect(st?.observedAt).toBe(limitAt)
    const items = await allItems(opened.session.journal)
    expect(items.some((i) => JSON.stringify(i.body).includes('UNREL_SENTINEL'))).toBe(false)
    expect(await statusCount(opened.session.journal)).toBe(1)
  })

  it('repairs delayed indexed Codex proof while preserving the normal running guard', async () => {
    const env = await createEnv()
    const home = join(env.root, 'codex')
    vi.stubEnv('CODEX_SQLITE_HOME', '')
    vi.spyOn(codexHomes, 'resolveOrcaManagedCodexHomePath').mockReturnValue(join(env.root, 'm'))
    vi.spyOn(codexHomes, 'getSystemCodexHomePath').mockReturnValue(join(env.root, 's'))
    const view = codexView('chat-cx', home)
    env.store.setView(view)
    const rootId = await seedRoot(env, view, 'cx-1', { uid: 'u:cx-1' })
    const wSpy = vi.spyOn(foreignReads, 'readCodexGoneRunRolloutFromWorker')
    wSpy.mockResolvedValueOnce({ status: 'unavailable' })
    const agents = agentsOf(codexGone.proveCodexGoneRunUsageLimit, codexGone.catchUpCodexGoneRun)
    const opened = await env.openFg(view, agents)
    expect(opened.pendingGoneRunRepair?.rootItemId).toBe(rootId)
    const failedAt = NOW + 6_000
    await writeCodexFile(home, failedAt)
    wSpy.mockImplementation((h, s, id) =>
      readCodexGoneRunRollout({ codexHomePath: h, sqliteHomeEnv: s, threadId: id })
    )
    const settled = (await opened.session.journal.reads.item(rootId))!
    const norm = {
      record: view,
      journal: opened.session.journal,
      runningItem: settled,
      logger: env.logger
    }
    expect(await codexGone.catchUpCodexGoneRun(norm)).toBeUndefined()
    expect((await turnOf(opened.session.journal, rootId))?.state).toBe('interrupted')
    const recovered: string[] = []
    const repairs = env.makeRepairs(agents)
    repairs.bindRecovered((id) => recovered.push(id))
    env.sessions.set(view.sessionId, opened.session)
    repairs.track(view.sessionId, opened.pendingGoneRunRepair)
    await env.step(10_000)
    expect([repairs.hasPending(view.sessionId), recovered]).toEqual([false, [view.sessionId]])
    const t = await turnOf(opened.session.journal, rootId)
    expect(t).toMatchObject({ state: 'completed', outcome: 'failure', completedAt: failedAt })
    expect(await statusCount(opened.session.journal)).toBe(1)
  })

  it('handles eviction temp-handle cleanup, remount, uncertain commits, already-committed status, kept-to-gone, and fresh host start', async () => {
    const env = await createEnv()
    const home = join(env.root, 'claude')
    const viewDone = claudeView('chat-done', home)
    env.store.setView(viewDone)
    await seedRoot(env, viewDone, 'done-1', { withStatus: true })
    const doneOpen = await env.openFg(viewDone)
    const doneTurn = await turnOf(doneOpen.session.journal, 'turn:done-1')
    expect([doneOpen.pendingGoneRunRepair, doneTurn?.outcome]).toEqual([undefined, 'failure'])
    const view = claudeView('chat-evict', home)
    env.store.setView(view)
    const rootId = await seedRoot(env, view, 'ev-1')
    const proveSpy = vi.fn()
    const agents = agentsOf(proveSpy, incomplete)
    const opened = await env.openFg(view, agents)
    const openSpy = vi.spyOn(journalFactory, 'openAgentSessionJournal')
    const repairs = env.makeRepairs(agents)
    const recovered: string[] = []
    repairs.bindRecovered((id) => recovered.push(id))
    repairs.track(view.sessionId, opened.pendingGoneRunRepair)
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
    expect([closedTemp, repairs.hasPending(view.sessionId)]).toEqual([1, true])
    env.sessions.set(view.sessionId, opened.session)
    const adoptedClose = vi.spyOn(opened.session.journal, 'close')
    const origAppend = opened.session.journal.appendLifecycleBatch.bind(opened.session.journal)
    vi.spyOn(opened.session.journal, 'appendLifecycleBatch').mockImplementationOnce(async (b) => {
      await origAppend(b)
      throw new Error('after-commit')
    })
    proveSpy.mockResolvedValueOnce(PROOF)
    await env.step(20_000)
    const host2Pending = env.makeRepairs(agents).hasPending(view.sessionId)
    expect([
      repairs.hasPending(view.sessionId),
      recovered,
      adoptedClose.mock.calls.length,
      host2Pending
    ]).toEqual([false, [view.sessionId], 0, false])
    expect((await turnOf(opened.session.journal, rootId))?.state).toBe('completed')
    const vKept = claudeView('chat-kept', home)
    env.store.setView(vKept)
    await seedRoot(env, vKept, 'kept-1')
    const base = { store: env.store, journalDatabase: env.db, logger: env.logger }
    const oKept = await openStructuredAgentSessionConversationJournal(base, vKept, {
      acquisition: true
    })
    cleanups.push(() => oKept.session.journal.close())
    const keptEv = await settleGoneStructuredAgentSessionGeneration(
      { ...base, agents },
      vKept.sessionId,
      oKept.session
    )
    expect(keptEv?.rootItemId).toBe('turn:kept-1')
  })

  it('preserves shared stop notices and cancels on Stop, queued send, rewind, authority change, deletion, no-match, damage, and disposal', async () => {
    const env = await createEnv()
    const home = join(env.root, 'claude')
    const track = async (
      id: string,
      proveImpl: NonNullable<Ad['proveGoneRunUsageLimit']>,
      sib?: string
    ) => {
      const v = claudeView(id, home)
      env.store.setView(v)
      await seedRoot(env, v, id, sib ? { sibling: sib } : undefined)
      const ag = agentsOf(proveImpl, incomplete)
      const o = await env.openFg(v, ag)
      env.sessions.set(id, o.session)
      const r = env.makeRepairs(ag)
      r.track(id, o.pendingGoneRunRepair)
      return { v, o, r }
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
    env.store.setView(claudeView('chat-fence', home, 2))
    const delC = await track('chat-del', async () => PROOF)
    env.store.setView(null, 'chat-del')
    const missC = await track('chat-miss', async () => ({ kind: 'no-match' }))
    const dmgC = await track('chat-dmg', async () => {
      throw new JournalDamageError('corrupt')
    })
    const dispC = await track('chat-disp', async () => PROOF)
    dispC.r.dispose()

    const cancelled = [stopC, qC, rwC, fenceC, delC, missC, dmgC, dispC]
    await env.step(10_000)
    expect(sib.r.hasPending('chat-sib')).toBe(false)

    expect(await statusCount(sib.o.session.journal)).toBe(2)
    for (const c of cancelled) {
      expect(c.r.hasPending(c.v.sessionId)).toBe(false)
      expect((await turnOf(c.o.session.journal, `turn:${c.v.sessionId}`))?.state).toBe(
        'interrupted'
      )
    }
    expect((await stopC.o.session.journal.reads.latestStop())?.event.reason).toBe('user-stop')
  })

  it('scales O(1) timers with zero extra adoption SQL and zero empty-tick work across N=10 and 10N=100', async () => {
    const env = await createEnv()
    const pointSpy = vi.spyOn(env.db.readers, 'point')
    const proveSpy = vi.fn().mockResolvedValue({ kind: 'no-match' as const })
    const repairs = env.makeRepairs(agentsOf(proveSpy))
    const failureTextContext = { agentName: 'Claude', surface: 'row' as const }
    const beforeCur = { epoch: '1', sequence: 1 }
    const afterCur = { epoch: '1', sequence: 3 }
    const fakeEv = (id: string) => {
      const opts = { sessionId: id, deathEvidence: DEATH, replaced: undefined, failureTextContext }
      const settle = { before: beforeCur, after: afterCur, count: 2, opts }
      const ids = { sessionId: id, epoch: '1', rootItemId: `turn:${id}`, turnId: id }
      return { ...ids, userItemId: `u:${id}`, began: NOW, authorityKey: 'k', settle }
    }
    for (const n of [10, 100]) {
      pointSpy.mockClear()
      const before = vi.getTimerCount()
      for (let i = 0; i < n; i++) {
        repairs.track(`s-${n}-${i}`, fakeEv(`s-${n}-${i}`))
      }
      expect([pointSpy.mock.calls.length, vi.getTimerCount() - before]).toEqual([0, 1])
      for (let i = 0; i < n; i++) {
        repairs.cancel(`s-${n}-${i}`)
      }
      expect(vi.getTimerCount() - before).toBe(0)
    }
    pointSpy.mockClear()
    proveSpy.mockClear()
    const timerSpy = vi.spyOn(globalThis, 'setTimeout')
    await env.step(600_000)
    const calls = [
      pointSpy.mock.calls.length,
      proveSpy.mock.calls.length,
      timerSpy.mock.calls.length
    ]
    expect(calls).toEqual([0, 0, 0])
  })
})
