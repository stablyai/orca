import * as processScan from './codex-shared-lease-process-scan'
import type * as CodexRelay from '../codex-app-server-relay'
import * as closingsMod from '../codex-thread-closings'
import { withProviderRelayRebind } from '../../../provider-relay/provider-relay-kept-rebind'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE as CONT } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { agentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { codexConnectionOpener } from '../../structured/acquisition/codex-structured-connection-opener'
import { CodexStructuredSessionAdapter } from '../../structured/session-lifecycle/codex-structured-session-adapter'
import { CODEX_STRUCTURED_AGENT } from '../../structured/launch/codex-structured-agent-definition'
import { codexStructuredLaunchPart } from '../../structured/launch/codex-structured-launch-resolution'
import { composeStructuredLaunch } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import * as rigFix from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import * as hostData from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import * as keptFix from '../../../native-chat/agent-session-wire/host/testing/provider-relay-kept-run.test-fixture'
import * as liveness from '../../../provider-relay/provider-relay-run-liveness'
import { CodexSharedServer } from './codex-shared-server'
import { installProviderRelayRecords } from '../../../provider-relay/provider-relay-placed-records'
import * as poolMod from './codex-shared-server-pool'
import { CodexKeptWorkActiveError, codexPooledRunOf } from './codex-shared-server-kept-runs'
import { installProviderRelayRoute } from '../../../provider-relay/app-provider-relays'
import { chat, launch } from './codex-shared-server-pool-fixture'
import * as relayed from './codex-shared-server-relayed.test-fixture'

vi.mock('../codex-app-server-relay', async (o) => {
  const fx = await import('./codex-shared-server-relayed.test-fixture')
  return fx.withScriptedRelay(await o<typeof CodexRelay>())
})

const roots: string[] = []
const [S, m, SIB] = [hostData.HOST_TEST_SESSION, 'managed' as const, 'session-sibling']
const [helpers, itShared] = [['helper', 'grandchild'], it.skipIf(process.platform === 'win32')]
const defer = <T = void>() => Promise.withResolvers<T>()
const empty = async () => ({})
const relays = () => relayed.scriptedRelays()
const qStart = { startedFor: 'queued-turn', passive: false, current: () => true }
const nonQ = { ...qStart, startedFor: undefined }
const cHome = (p: string) => agentSessionAccountHome(CODEX_STRUCTURED_AGENT, p)
const homeVar = (path: string) => ({ variable: 'CODEX_HOME' as const, path })
const acct = (accountId: string, codexHome: string) => ({ route: m, accountId, codexHome })
const turn = (id: string, status: string) => ({ id, status, items: [] })
const ENDED = { exit: { code: 0, signal: null }, pendingCount: 0, ackedSeq: 20, nextSeq: 20 }
const noEnv = { resolveBaseEnvironment: empty, resolveAgentEnvironment: empty }
const src = (p?: string) => (p ? { subAgent: { thread_spawn: { parent_thread_id: p } } } : null)
const emit = (r: relayed.ScriptedRelay, method: string, params: object) =>
  r.channel.emit(JSON.stringify({ jsonrpc: '2.0', method, params }))
const payloads = (r: relayed.ScriptedRelay | undefined, method: string) =>
  r?.payloads.filter((p) => p.method === method) ?? []
const rejCode = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code })
const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
const EARLY = new Set(['ordinary', 'opener', 'unproven', 'deferred', 'not-loaded', 'detached'])

type MapS = Map<string, string>
type MockOpts = { parents?: MapS; turns?: MapS; onUnsub?: () => unknown }
function mockReads(r: relayed.ScriptedRelay, loaded: () => string[], opts: MockOpts = {}) {
  r.respond = (meth, { threadId }) => {
    const [id, t] = [String(threadId), opts.turns?.get(String(threadId))]
    if (meth === 'turn/interrupt' && t) {
      emit(r, 'turn/completed', { threadId, turn: turn(t, 'interrupted') })
      opts.turns?.delete(id)
      return {}
    }
    return {
      'thread/loaded/list': () => ({ data: loaded(), nextCursor: null }),
      'thread/read': () => ({ thread: { id, source: src(opts.parents?.get(id)) } }),
      'thread/turns/list': () => ({ data: t ? [turn(t, 'inProgress')] : [], nextCursor: null }),
      'thread/unsubscribe': () => opts.onUnsub?.()
    }[meth]?.()
  }
}

afterEach(async () => {
  installProviderRelayRoute(null)
  installProviderRelayRecords(null)
  liveness.installProviderRelayRunGate(null)
  ;[vi.useRealTimers, vi.restoreAllMocks, relayed.resetScriptedRelays, vi.unstubAllEnvs].forEach(
    (f) => f()
  )
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })))
})

it('keeps unconfirmed unload state until thread/closed, notLoaded, or dispose', async () => {
  fakeTimers()
  const c = new closingsMod.CodexThreadClosings()
  const wait = closingsMod.waitForConfirmedCodexThreadUnload
  const unsub = (id: string, status: string) => c.unsubscribe(id, async () => ({ status }))
  await unsub('t1', 'unsubscribed')
  const first = wait('t1')
  await vi.advanceTimersByTimeAsync(10_000)
  const retry1 = await wait('t1')
  await closingsMod.waitForCodexThreadClosings('t1')
  c.closed('t1')
  await unsub('t2', 'notSubscribed')
  const u2 = await wait('t2')
  await unsub('t2', 'notLoaded')
  await unsub('t3', 'notSubscribed')
  const u3 = await wait('t3')
  c.dispose()
  const got = [await first, retry1, await wait('t1'), u2, await wait('t2'), u3, await wait('t3')]
  expect(got).toEqual([false, false, true, false, true, false, true])
})

itShared('separates managed identities and drops a superseded fresh start', async () => {
  const [pool, spec] = [relayed.relayedPool(async () => true), launch()]
  const [h, base] = [spec.env.CODEX_HOME, { skillRoots: [], start: qStart }]
  const open = (id: string) =>
    pool.open(spec, chat().handlers, { ...base, sessionId: id, launchAccount: acct(id, h) })
  const [first, second] = [relayed.leaseOf(await open('A')), relayed.leaseOf(await open('B'))]
  expect([second.launchAccount?.accountId, relays().length]).toEqual(['B', 2])
  const [prepared, release] = [defer(), defer()]
  let current = true
  const start = { ...qStart, current: () => current }
  const freshStart = async () => (prepared.resolve(), await release.promise, null)
  const sup = { sessionId: 'superseded-start', skillRoots: [], start, freshStart }
  const starting = pool.open(launch('/fixture/another-home'), {}, sup)
  await prepared.promise
  current = false
  release.resolve()
  await expect(starting).rejects.toThrow('agent_kept_running_unreachable')
  expect(relays()).toHaveLength(2)
  await Promise.all([first.close(), second.close()])
})

async function runMove(sc: string) {
  const [defU, notL] = [sc === 'deferred', sc === 'not-loaded']
  const [delW, pers] = [sc === 'delayed-write', sc === 'persistent']
  const root = await mkdtemp(join(tmpdir(), 'orca-codex-account-move-'))
  roots.push(root)
  const [A, B, H] = [join(root, 'account-a'), join(root, 'account-b'), join(root, 'home')]
  const env = { HOME: H, USERPROFILE: H, CODEX_HOME: '', ORCA_USER_DATA_PATH: join(root, 'ud') }
  Object.entries(env).forEach(([k, v]) => vi.stubEnv(k, v))
  const [write, rebind, retry] = [defer(), defer(), defer<boolean>()]
  let [home, oldW, sweeps, endWrites, attached] = [A, '', 0, 0, true]
  let relayPatch: Record<string, unknown> = {}
  relayed.recordScriptedRelayPlacements()
  const passSweep = sc === 'ordinary' || sc === 'unproven' || defU || notL
  const sweep = async (_pid: number, w: string) =>
    w !== oldW || passSweep
      ? true
      : (sweeps++, delW || (sweeps !== 1 && (pers && sweeps === 2 ? false : retry.promise)))
  const pool = new poolMod.CodexSharedServerPool(undefined, sc === 'detached' ? undefined : sweep)
  vi.spyOn(poolMod, 'sharedCodexServerPool').mockReturnValue(pool)
  const opens = vi.spyOn(pool, 'open')
  const rRow = ({ child: c, chatKey }: relayed.ScriptedRelay) => {
    const base = { ...keptFix.relay(c.relayId), chatKey, agent: 'codex-shared', attached }
    return { ...base, ...relayPatch }
  }
  const client = keptFix.daemon(keptFix.INSTANCE, () => relays().map(rRow))
  const [cur, all, idle] = [async () => client, async () => [client], () => null]
  installProviderRelayRoute({ current: cur, all, appVersion: 'test', idleStopMs: idle })
  type Deps = ConstructorParameters<typeof CodexStructuredSessionAdapter>[0]
  let resolveLaunch!: Deps['resolveLaunch']
  let host!: Awaited<ReturnType<typeof rigFix.createQueuedMessageTestRig>>['host']
  const onEvent: Deps['onEvent'] = (e) => {
    if (e.type === 'options-reported' || (e.type === 'ended' && 'cause' in e)) {
      host.handleAdapterEvent(e)
    }
  }
  const adapter = new CodexStructuredSessionAdapter({
    resolveLaunch: (i) => resolveLaunch(i),
    sharedServers: () => true,
    onDispatchSettledLate: (o) => host.settleLateDispatch(o),
    onEvent,
    readProcessStartTime: async () => 1
  })
  const rig = await rigFix.createQueuedMessageTestRig({
    attach: { accountHome: homeVar(A) },
    hostDeps: { adapter, launchAccountHome: async () => homeVar(home) },
    beforeAttach: (created, dir) => {
      host = created
      const { store } = host.deps
      const endPooledRunPart = async (id: string, w: string) => {
        if (delW && id === S && w === oldW && ++endWrites === 1) {
          await write.promise
          throw new Error('retirement write failed')
        }
        await store.updateRecord(id, { kind: 'pooled-run-part-ended', workload: w })
      }
      const [get, list] = [(id: string) => store.getRecord(id), () => store.listRecords()]
      installProviderRelayRecords({ get, list, endPooledRunPart })
      const prep = async () => ({ route: m, home: cHome(home), accountId: home === A ? 'A' : 'B' })
      const cmd = () => ({ command: '/usr/local/bin/codex', prefixArgs: [] })
      const part = codexStructuredLaunchPart({
        resolveCommand: cmd,
        resolveLaunchArgs: () => [],
        prepareLaunchAccountHome: prep,
        savedSession: { hasProviderTurn: async () => true }
      })
      const base = { store, resolveWorkspacePath: async () => dir, ...noEnv }
      const compose = composeStructuredLaunch(CODEX_STRUCTURED_AGENT, base, part)
      resolveLaunch = async (i) => ({ ...(await compose(i)), codexVersion: 'codex-cli 0.167.0' })
    }
  })
  const child = (id = S) => rig.host.collaboratorsForTests().sessions.get(id)?.child
  const record = (id = S) => rig.store.getRecord(id)!
  const sendChat = async (text: string, opts?: Parameters<typeof rig.send>[2]) => {
    const s = rig.send(text, undefined, opts)
    return (expect(await s.result).toMatchObject({ ok: true }), s.id)
  }
  const sendCont = () => sendChat('Continue', { fence: record().lease.runtimeFence })
  const sendLim = () => sendChat(CONT, { fence: record().lease.runtimeFence, personsMessage: true })
  const expectState = (id: string, dispatchState: string, sid?: string) =>
    eventually(async () => expect(await rig.submission(id, sid)).toMatchObject({ dispatchState }))
  try {
    await rig.host.setSessionTabVisibility(S, true)
    await eventually(() => expect(child()?.phase).toBe('ready'))
    const old = codexPooledRunOf(S)!
    oldW = old.workload
    const [oldFence, a] = [record().lease.runtimeFence, relays()[0]!]
    const oldLease = relayed.leaseOf(await opens.mock.results[0]?.value)
    expect(oldLease.host).toBeInstanceOf(CodexSharedServer)
    const server = oldLease.host as CodexSharedServer
    const thread = activeProviderContext(record()).head!.handle.nativeId
    const rollout = (d: string) =>
      join(d, 'sessions', '2026', '12', '16', `rollout-2026-12-16T00-00-00-${thread}.jsonl`)
    const contents = '{"type":"session_meta","payload":{}}\n'
    const noRolloutB = () => expect(readFile(rollout(B))).rejects.toHaveProperty('code', 'ENOENT')
    await mkdir(dirname(rollout(A)), { recursive: true })
    await writeFile(rollout(A), contents)
    const lim = { fence: oldFence, resetsAt: hostData.HOST_TEST_NOW + 60_000 }
    const addLimit = () => appendUsageLimitedTurn(rig.journal(), lim)
    const handBack = async (waitNull = false) => {
      expect(await server.keep.handToDaemon(null)).toBe(true)
      server.exitedWith(new Error('codex app-server handed back to its daemon'))
      attached = false
      liveness.installProviderRelayRunGate(async (id, opts) => {
        const p = rig.store.getRecord(id)
        return p ? liveness.providerRelayRunLiveness(p, { ...opts, fresh: true }) : 'gone'
      })
      if (waitNull) {
        await eventually(() => expect(child()).toBeNull())
      }
    }
    const expectMoved = async (sentId: string, accept = true) => {
      const exp = { route: 'managed', accountId: 'B', accountHome: cHome(B) }
      const params = expect.objectContaining({ threadId: thread, clientUserMessageId: sentId })
      await eventually(() => {
        expect(record().launchedAccount).toMatchObject(exp)
        expect(payloads(relays()[1], 'turn/start')).toEqual([{ method: 'turn/start', params }])
      })
      expect(await readFile(rollout(B), 'utf8')).toBe(contents)
      const moved = [codexPooledRunOf(S)?.workload !== oldW, record().lease.runtimeFence > oldFence]
      expect(moved).toEqual([true, true])
      if (accept) {
        await expectState(sentId, 'accepted')
      }
    }
    const waitFallback = async (sendFn: () => Promise<string>, u: PromiseWithResolvers<void>) => {
      fakeTimers()
      const id = await sendFn()
      await u.promise
      await relayed.settleTurns()
      await noRolloutB()
      await vi.advanceTimersByTimeAsync(10_000)
      vi.useRealTimers()
      await expectState(id, 'rejected')
      await noRolloutB()
    }
    const target = { launch: { env: { CODEX_HOME: B } } }
    if (EARLY.has(sc)) {
      if (sc === 'ordinary') {
        const unsub = defer()
        const onUnsub = () => (unsub.resolve(), { status: 'unsubscribed' })
        mockReads(a, () => [thread], { onUnsub })
        await addLimit()
        home = B
        await waitFallback(sendLim, unsub)
        await expectState(await sendLim(), 'rejected')
        await noRolloutB()
        expect([relays().length, server.exited]).toEqual([1, false])
        emit(a, 'thread/closed', { threadId: thread })
        await expectMoved(await sendLim())
        return
      }
      home = B
      await handBack(true)
      if (sc === 'opener') {
        const [sh, st, g] = [{ sharedServers: () => true }, { start: nonQ }, () => pool]
        const open = (id: string, d: string) => {
          const la = { launchAccount: acct(id, d) }
          return codexConnectionOpener(sh, S, la, st, process.platform, g)(launch(d), {})
        }
        await rejCode(open('B', B), 'held-by-other')
        const same = relayed.leaseOf(await open('A', A))
        expect([same.id, relays().length, await same.close()]).toEqual([old.workload, 1, true])
        return
      }
      if (sc === 'unproven') {
        relayPatch = { ...ENDED, treeCloseUnproven: true, treeCloseRetryable: true }
        await expectState(await sendCont(), 'rejected')
        await noRolloutB()
        expect([codexPooledRunOf(S), relays().length]).toEqual([old, 1])
        relayPatch = ENDED
        await expectMoved(await sendCont())
        return
      }
      if (defU || notL) {
        const unsubs = [defer(), defer()]
        let calls = 0
        const status = notL ? 'notLoaded' : 'unsubscribed'
        mockReads(a, () => [thread], { onUnsub: () => (unsubs[calls++]?.resolve(), { status }) })
        if (notL) {
          await expectMoved(await sendCont())
          return
        }
        await waitFallback(sendCont, unsubs[0]!)
        expect(relays()).toHaveLength(1)
        const id2 = await sendCont()
        await unsubs[1]!.promise
        await relayed.settleTurns()
        await noRolloutB()
        emit(relays()[0]!, 'thread/closed', { threadId: thread })
        await expectMoved(id2)
        return
      }
      const resolveKept = vi.spyOn(pool.kept, 'serverForDelete')
      const idleTimers = pool['idleTimers'].size
      await rejCode(pool.preparePlacedRun(S, target, nonQ, thread), 'held-by-other')
      expect(resolveKept).not.toHaveBeenCalled()
      expect([pool['idleTimers'].size, relays()[0]?.child]).toEqual([idleTimers, a.child])
      const tag = (p: number[]) => (x: string) => (x === oldW ? p : [])
      const scanRes = (p: number[]) => ({ bounded: true, unreadable: [], tagged: tag(p) })
      const scan = vi.spyOn(processScan, 'scanCodexLeaseProcesses')
      scan.mockResolvedValue(scanRes([4242]))
      const prepare = vi.spyOn(pool, 'preparePlacedRun')
      const id = await sendCont()
      await expectState(id, 'rejected')
      const idx = prepare.mock.calls.findIndex(([, , s]) => s.startedFor === id)
      const err = prepare.mock.results[idx]?.value
      await expect(err).rejects.toBeInstanceOf(CodexKeptWorkActiveError)
      await eventually(() => expect(child()?.phase).toBe('ready'))
      expect([codexPooledRunOf(S), a.requests.includes('turn/start')]).toEqual([old, false])
      scan.mockResolvedValue(scanRes([]))
      expect(await adapter.closeSession(S)).toBe(true)
      return
    }
    const sibParams = hostData.hostTestAttachParams(null, {
      envelope: { ...hostData.hostTestAttachParams(null).envelope, sessionId: SIB },
      accountHome: homeVar(A),
      providerHandle: { kind: 'codex' as const, threadId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f61' }
    })
    expect(await rig.host.attach(rigFix.QUEUED_RIG_CALLER, sibParams)).toMatchObject({ ok: true })
    await eventually(() => expect(child(SIB)?.phase).toBe('ready'))
    expect(relays()).toHaveLength(1)
    const sibThread = activeProviderContext(record(SIB)).head!.handle.nativeId
    const sibId = await sendChat('sibling stays on A', { sessionId: SIB })
    const sibP = expect.objectContaining({ threadId: sibThread, clientUserMessageId: sibId })
    await eventually(() =>
      expect(a.payloads).toContainEqual({ method: 'turn/start', params: sibP })
    )
    const sibTurn = `turn-${a.requests.indexOf('turn/start') + 1}`
    const liveTurns = new Map(helpers.map((id) => [id, `turn-${id}`]))
    const parents = new Map(Object.entries({ [helpers[0]]: thread, [helpers[1]]: helpers[0] }))
    mockReads(a, () => [thread, sibThread, ...parents.keys()], { parents, turns: liveTurns })
    for (const [id, parent] of parents) {
      emit(a, 'thread/started', { thread: { id, source: src(parent) } })
      emit(a, 'turn/started', { threadId: id, turn: turn(liveTurns.get(id)!, 'inProgress') })
    }
    await addLimit()
    home = B
    const oldOpens = payloads(a, 'thread/resume').length
    let sentId = await sendLim()
    await eventually(() => expect(delW ? endWrites : sweeps).toBe(delW ? 1 : 2))
    await noRolloutB()
    expect([payloads(a, 'thread/resume').length, codexPooledRunOf(S), relays().length]).toEqual([
      oldOpens,
      old,
      1
    ])
    const intr = payloads(a, 'turn/interrupt').map((p) => p.params?.threadId)
    expect(intr.sort()).toEqual([...helpers].sort())
    expect(payloads(a, 'turn/start').filter((p) => p.params?.threadId === thread)).toHaveLength(0)
    if (!delW) {
      expect(oldLease.closeResult).toEqual({ root: 'exited', tree: 'live' })
      expect(server.draining).toBe(true)
    }
    const finishSib = async () => {
      expect(codexPooledRunOf(SIB)?.relayId).toBe(old.relayId)
      emit(a, 'turn/completed', { threadId: sibThread, turn: turn(sibTurn, 'completed') })
      await expectState(sibId, 'accepted', SIB)
    }
    const closeSib = async () => (await finishSib(), await adapter.closeSession(SIB), handBack())
    if (delW) {
      await closeSib()
      write.resolve()
    } else if (pers) {
      await expectState(sentId, 'rejected')
      const aOpts = { sessionId: S, skillRoots: [], start: qStart, launchAccount: acct('A', A) }
      await rejCode(pool.open(launch(A), {}, aOpts), 'tree-close-unproven')
      const closed = vi.spyOn(server, 'closed', 'get').mockReturnValue(true)
      const stop = vi.spyOn(server, 'stop').mockResolvedValue(false)
      await rejCode(pool.preparePlacedRun(S, target, qStart, thread), 'tree-close-unproven')
      expect([stop.mock.calls.length, sweeps]).toEqual([0, 2])
      ;[closed, stop].forEach((s) => s.mockRestore())
      await closeSib()
      void withProviderRelayRebind(S, () => rebind.promise)
      retry.resolve(true)
      parents.set('late-helper', helpers[1])
      sentId = await sendLim()
    } else {
      retry.resolve(true)
    }
    await expectMoved(sentId, false)
    if (delW) {
      expect([sweeps, endWrites]).toEqual([1, 2])
    } else if (pers) {
      const late = { method: 'thread/unsubscribe', params: { threadId: 'late-helper' } }
      expect(a.payloads).toContainEqual(late)
      expect(relays()[0]?.child).not.toBe(a.child)
    } else {
      await finishSib()
    }
    await expectState(sentId, 'accepted')
  } finally {
    ;[rebind, write].forEach((d) => d.resolve())
    retry.resolve(true)
    await rig.dispose()
  }
}

const cases = ['delayed-sweep', 'persistent', 'delayed-write', 'opener', 'unproven', 'ordinary']
const more = ['deferred', 'not-loaded', ...(process.platform === 'linux' ? ['detached'] : [])]
itShared.each([...cases, ...more])('moves a limited chat after workload ends (%s)', runMove, 15000)
