import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createStatsSlice } from '../process-stats/stats'
import {
  createHost,
  deferred,
  flush,
  loose,
  makeScanState,
  makeSnapshot,
  setupRich,
  waitFor,
  type FakeHost,
  type RichSnapshot,
  type RichSummary,
  type ScanState,
  type TestFailure,
  type TestRange,
  type TestScope,
  type TestState
} from './usage-provider-slice-fixture'
import { createClaudeUsageSlice } from './usage-provider-slices'

const remoteHosts = vi.hoisted(
  () => new Map<string, Record<string, (args?: unknown) => Promise<unknown>>>()
)

vi.mock('../../../runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (
    target: { environmentId: string },
    method: string,
    params: { method: string; params?: unknown }
  ) => {
    if (method !== 'usage.call') {
      throw new Error(`unexpected RPC ${method}`)
    }
    const host = remoteHosts.get(target.environmentId)
    const [prefix, verb] = params.method.split(':')
    if (!host || prefix !== 'claudeUsage' || !host[verb]) {
      throw new Error(`missing fake host or RPC ${params.method}`)
    }
    return host[verb](params.params)
  }
}))

vi.mock('../../../runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: async () => true
}))

beforeEach(() => {
  remoteHosts.clear()
})

type RemoteStoreActions = {
  setStatsHost: (host: { kind: 'local' } | { kind: 'environment'; environmentId: string }) => void
  observeClaudeUsage: () => () => void
  setClaudeUsageRange: (range: TestRange) => Promise<void>
  setClaudeUsageScope: (scope: TestScope) => Promise<void>
  refreshClaudeUsage: () => Promise<void>
}

function setupRemoteStore() {
  let state: TestState = {}
  const set = (patch: TestState): void => {
    state = { ...state, ...patch }
  }
  const get = () => state
  const stats = createStatsSlice(loose(set), loose(get), loose({}))
  const claude = createClaudeUsageSlice(loose(set), loose(get), loose({}))
  const actions = loose<RemoteStoreActions>({ ...stats, ...claude })
  set(actions)
  const all = () => ({
    host: state.statsHost,
    epoch: loose<number>(state.statsHostEpoch),
    scope: loose<TestScope>(state.claudeUsageScope),
    range: loose<TestRange>(state.claudeUsageRange),
    summary: loose<RichSummary | null>(state.claudeUsageSummary),
    daily: state.claudeUsageDaily,
    modelBreakdown: state.claudeUsageModelBreakdown,
    projectBreakdown: state.claudeUsageProjectBreakdown,
    recentSessions: state.claudeUsageRecentSessions,
    scanState: loose<ScanState | null>(state.claudeUsageScanState),
    failure: loose<TestFailure | null>(state.claudeUsageFailure)
  })
  return {
    all,
    summary: () => all().summary,
    scan: () => all().scanState,
    failure: () => all().failure,
    actions: {
      setHost: (environmentId: string) =>
        actions.setStatsHost({ kind: 'environment', environmentId }),
      observe: () => actions.observeClaudeUsage(),
      setRange: (range: TestRange) => actions.setClaudeUsageRange(range),
      refresh: () => actions.refreshClaudeUsage()
    }
  }
}

function registerRemoteHost(environmentId: string, host: FakeHost): void {
  remoteHosts.set(environmentId, {
    getScanState: () => host.api.getScanState(),
    setEnabled: (args) => host.api.setEnabled(loose<{ enabled: boolean }>(args)),
    refresh: (args) => host.api.refresh(loose<{ force?: boolean } | undefined>(args)),
    getSnapshot: (args) =>
      host.api.getSnapshot(loose<Parameters<FakeHost['api']['getSnapshot']>[0]>(args))
  })
}

async function setupHostSwitch() {
  const store = setupRemoteStore()
  const hostA = createHost({ lastScanCompletedAt: 10 })
  const hostB = createHost({ lastScanCompletedAt: 20 })
  registerRemoteHost('env-a', hostA)
  registerRemoteHost('env-b', hostB)
  const gateA = deferred<RichSnapshot>()
  const refreshA = deferred<ScanState>()
  hostA.respondSnapshot(
    () => makeSnapshot('orca', '30d', 300, hostA.state.scanState, 'a-base-300'),
    () => gateA.promise
  )
  hostA.respondRefresh(() => refreshA.promise)
  const gateB30 = deferred<RichSnapshot>()
  const refreshB = deferred<ScanState>()
  hostB.respondSnapshot(
    () => makeSnapshot('orca', '7d', 800, hostB.state.scanState, 'b-base-800'),
    () => gateB30.promise,
    () => makeSnapshot('orca', '30d', 650, hostB.state.scanState, 'b-fresh-650')
  )
  hostB.respondRefresh(() => {
    hostB.state.scanState = { ...hostB.state.scanState, isScanning: true }
    return refreshB.promise
  })
  store.actions.setHost('env-a')
  await flush()
  const cleanupA = store.actions.observe()
  await waitFor(() => hostA.state.refreshCalls.length === 1, 'A refresh')
  const aSelect = store.actions.setRange('7d')
  await waitFor(() => hostA.state.snapshotCalls.length === 2, 'A side requested')
  store.actions.setHost('env-b')
  await flush()
  cleanupA()
  const cleanupB = store.actions.observe()
  await waitFor(() => hostB.state.refreshCalls.length === 1, 'B refresh')
  const bSelect30 = store.actions.setRange('30d')
  await flush()
  expect(hostB.state.snapshotCalls).toEqual([
    { scope: 'orca', range: '7d' },
    { scope: 'orca', range: '30d' }
  ])
  return { store, hostA, hostB, gateA, refreshA, gateB30, refreshB, aSelect, bSelect30, cleanupB }
}

async function reachQueuedRound2() {
  const ctx = setupRich()
  const gateG1 = deferred<RichSnapshot>()
  const gateG2 = deferred<RichSnapshot>()
  const refresh1 = deferred<ScanState>()
  const refresh2 = deferred<ScanState>()
  ctx.host.respondSnapshot(
    () => makeSnapshot('orca', '30d', 300, makeScanState(), 'r1-base-300'),
    () => gateG1.promise,
    () => makeSnapshot('orca', '7d', 720, ctx.host.state.scanState, 'r1-post-720'),
    () => makeSnapshot('orca', '7d', 730, ctx.host.state.scanState, 'r2-base-730'),
    () => gateG2.promise,
    () => makeSnapshot('orca', '7d', 810, ctx.host.state.scanState, 'r2-fresh-810')
  )
  ctx.host.respondRefresh(
    () => refresh1.promise,
    () => refresh2.promise
  )
  const first = ctx.actions.fetch()
  await waitFor(() => ctx.host.state.refreshCalls.length === 1, 'round1 refresh')
  const selection = ctx.actions.setRange('7d')
  await waitFor(() => ctx.host.state.snapshotCalls.length === 2, 'G1 requested')
  const queued = ctx.actions.refresh()
  await flush()
  expect(ctx.host.state.refreshCalls).toHaveLength(1)
  ctx.host.state.scanState = makeScanState({ lastScanStartedAt: 100, lastScanCompletedAt: 2 })
  refresh1.resolve(ctx.host.state.scanState)
  await waitFor(() => ctx.host.state.refreshCalls.length === 2, 'round2 refresh')
  const g2Select = ctx.actions.setRange('7d')
  await flush()
  expect(ctx.host.state.snapshotCalls).toHaveLength(5)
  return { ctx, gateG1, gateG2, refresh2, first, selection, queued, g2Select }
}

describe('usage provider side projection generation and host isolation', () => {
  it('R7-A queued generation: G1 resolves before G2 write and writes nothing', async () => {
    const { ctx, gateG1, gateG2, refresh2, first, selection, queued, g2Select } =
      await reachQueuedRound2()
    const beforeG1 = ctx.all()
    expect(beforeG1.summary).toEqual({
      scope: 'orca',
      range: '7d',
      totalTokens: 730,
      group: 'r2-base-730'
    })
    gateG1.resolve(
      makeSnapshot('orca', '7d', 700, makeScanState({ lastScanStartedAt: 111 }), 'old-g1-700')
    )
    await flush()
    expect(ctx.all()).toEqual(beforeG1)
    expect(ctx.host.state.snapshotCalls).toHaveLength(5)
    ctx.actions.setRange('7d')
    await flush()
    expect(ctx.host.state.snapshotCalls).toHaveLength(5)
    gateG2.resolve(makeSnapshot('orca', '7d', 800, ctx.host.state.scanState, 'g2-800'))
    await flush()
    expect(ctx.summary()).toEqual({ scope: 'orca', range: '7d', totalTokens: 800, group: 'g2-800' })
    expect(ctx.scan()?.isScanning).toBe(true)
    ctx.host.state.scanState = makeScanState({ lastScanStartedAt: 100, lastScanCompletedAt: 3 })
    refresh2.resolve(ctx.host.state.scanState)
    await Promise.all([first, selection, queued, g2Select])
    await flush()
    expect(ctx.all()).toMatchObject({
      range: '7d',
      summary: { scope: 'orca', range: '7d', totalTokens: 810, group: 'r2-fresh-810' },
      failure: null,
      scanState: { isScanning: false, lastScanCompletedAt: 3 }
    })
    expect(ctx.host.state.refreshCalls).toHaveLength(2)
  })

  it('R7-B queued generation: G2 writes first and late G1 changes nothing', async () => {
    const { ctx, gateG1, gateG2, refresh2, first, selection, queued, g2Select } =
      await reachQueuedRound2()
    gateG2.resolve(makeSnapshot('orca', '7d', 800, ctx.host.state.scanState, 'g2-800'))
    await flush()
    const afterG2 = ctx.all()
    expect(afterG2.summary).toEqual({
      scope: 'orca',
      range: '7d',
      totalTokens: 800,
      group: 'g2-800'
    })
    expect(afterG2.scanState?.isScanning).toBe(true)
    gateG1.resolve(
      makeSnapshot('orca', '7d', 700, makeScanState({ lastScanStartedAt: 111 }), 'old-g1-700')
    )
    await flush()
    expect(ctx.all()).toEqual(afterG2)
    ctx.host.state.scanState = makeScanState({ lastScanStartedAt: 100, lastScanCompletedAt: 3 })
    refresh2.resolve(ctx.host.state.scanState)
    await Promise.all([first, selection, queued, g2Select])
    await flush()
    expect(ctx.all()).toMatchObject({
      range: '7d',
      summary: { scope: 'orca', range: '7d', totalTokens: 810, group: 'r2-fresh-810' },
      failure: null,
      scanState: { isScanning: false, lastScanCompletedAt: 3 }
    })
  })

  it('R7-C queued generation stays dead after failure and independent retry', async () => {
    const ctx = setupRich()
    const gateG1 = deferred<RichSnapshot>()
    const refresh1 = deferred<ScanState>()
    const refresh2 = deferred<ScanState>()
    const retryBaselineGate = deferred<RichSnapshot>()
    const retryRefreshGate = deferred<ScanState>()
    ctx.host.respondSnapshot(
      () => makeSnapshot('orca', '30d', 300, makeScanState(), 'r1-base-300'),
      () => gateG1.promise,
      () => makeSnapshot('orca', '7d', 720, ctx.host.state.scanState, 'r1-post-720'),
      () => makeSnapshot('orca', '7d', 730, ctx.host.state.scanState, 'r2-base-730'),
      () => retryBaselineGate.promise,
      () => makeSnapshot('orca', '7d', 810, ctx.host.state.scanState, 'retry-fresh-810')
    )
    ctx.host.respondRefresh(
      () => refresh1.promise,
      () => refresh2.promise,
      () => retryRefreshGate.promise
    )
    const first = ctx.actions.fetch()
    await waitFor(() => ctx.host.state.refreshCalls.length === 1, 'round1 refresh')
    const selection = ctx.actions.setRange('7d')
    await waitFor(() => ctx.host.state.snapshotCalls.length === 2, 'G1 requested')
    const queued = ctx.actions.refresh()
    await flush()
    expect(ctx.host.state.refreshCalls).toHaveLength(1)
    ctx.host.state.scanState = makeScanState({ lastScanStartedAt: 100, lastScanCompletedAt: 2 })
    refresh1.resolve(ctx.host.state.scanState)
    await waitFor(() => ctx.host.state.refreshCalls.length === 2, 'round2 refresh')
    refresh2.reject(new Error('queued force failed'))
    await flush()
    expect(ctx.all()).toMatchObject({
      range: '7d',
      summary: { scope: 'orca', range: '7d', totalTokens: 730, group: 'r2-base-730' },
      scanState: { isScanning: false },
      failure: { terminal: false, read: true, refresh: true, setting: false }
    })
    const retry = ctx.actions.refresh()
    await waitFor(() => ctx.host.state.snapshotCalls.length === 5, 'retry baseline requested')
    const beforeG1 = ctx.all()
    gateG1.resolve(
      makeSnapshot('orca', '7d', 700, makeScanState({ lastScanStartedAt: 111 }), 'old-g1-700')
    )
    await flush()
    expect(ctx.all()).toEqual(beforeG1)
    expect(ctx.host.state.snapshotCalls).toHaveLength(5)
    retryBaselineGate.resolve(
      makeSnapshot('orca', '7d', 800, makeScanState({ lastScanStartedAt: 100 }), 'retry-800')
    )
    await flush()
    await waitFor(() => ctx.host.state.refreshCalls.length === 3, 'retry refresh')
    expect(ctx.summary()).toEqual({
      scope: 'orca',
      range: '7d',
      totalTokens: 800,
      group: 'retry-800'
    })
    ctx.host.state.scanState = makeScanState({ lastScanStartedAt: 100, lastScanCompletedAt: 3 })
    retryRefreshGate.resolve(ctx.host.state.scanState)
    await retry
    await queued
    await first
    await selection
    await flush()
    expect(ctx.all()).toMatchObject({
      range: '7d',
      summary: { scope: 'orca', range: '7d', totalTokens: 810, group: 'retry-fresh-810' },
      failure: null,
      scanState: { isScanning: false, lastScanCompletedAt: 3 }
    })
    expect(ctx.host.state.refreshCalls).toHaveLength(3)
  })

  it('R5 host switch: B reads and shows 30d before scan end; late A success does not disturb it', async () => {
    const {
      store,
      hostA,
      hostB,
      gateA,
      refreshA,
      gateB30,
      refreshB,
      aSelect,
      bSelect30,
      cleanupB
    } = await setupHostSwitch()
    gateA.resolve(
      makeSnapshot('orca', '7d', 700, makeScanState({ lastScanStartedAt: 111 }), 'a-late-700')
    )
    await flush()
    const bRepeat = store.actions.setRange('30d')
    await flush()
    expect(hostB.state.snapshotCalls).toEqual([
      { scope: 'orca', range: '7d' },
      { scope: 'orca', range: '30d' }
    ])
    expect(store.all()).toMatchObject({
      epoch: 2,
      range: '30d',
      summary: { scope: 'orca', range: '7d', totalTokens: 800, group: 'b-base-800' },
      scanState: { isScanning: false }
    })
    hostA.state.scanState = makeScanState({ lastScanStartedAt: 100, lastScanCompletedAt: 11 })
    refreshA.resolve(hostA.state.scanState)
    await flush()
    expect(store.summary()).toEqual({
      scope: 'orca',
      range: '7d',
      totalTokens: 800,
      group: 'b-base-800'
    })
    gateB30.resolve(
      makeSnapshot(
        'orca',
        '30d',
        600,
        makeScanState({ lastScanStartedAt: 120, lastScanCompletedAt: 20, isScanning: true }),
        'b-cached-600'
      )
    )
    await flush()
    expect(store.all()).toMatchObject({
      epoch: 2,
      range: '30d',
      scope: 'orca',
      summary: { scope: 'orca', range: '30d', totalTokens: 600, group: 'b-cached-600' },
      scanState: { isScanning: true },
      failure: null
    })
    hostB.state.scanState = makeScanState({ lastScanStartedAt: 120, lastScanCompletedAt: 21 })
    refreshB.resolve(hostB.state.scanState)
    await Promise.all([aSelect, bSelect30, bRepeat])
    await flush()
    expect(store.all()).toMatchObject({
      epoch: 2,
      range: '30d',
      summary: { scope: 'orca', range: '30d', totalTokens: 650, group: 'b-fresh-650' },
      failure: null,
      scanState: { isScanning: false, lastScanCompletedAt: 21 }
    })
    expect(hostA.state.refreshCalls).toHaveLength(1)
    expect(hostB.state.refreshCalls).toHaveLength(1)
    expect(hostB.state.snapshotCalls.map((call) => call.range)).toEqual(['7d', '30d', '30d'])
    cleanupB()
  })

  it('R6 host switch: rejected late A side and refresh do not disturb B or clear its guard', async () => {
    const { store, hostB, gateA, refreshA, gateB30, refreshB, aSelect, bSelect30, cleanupB } =
      await setupHostSwitch()
    gateA.reject(new Error('late A cache failed'))
    refreshA.reject(new Error('late A refresh failed'))
    await flush()
    const bRepeat = store.actions.setRange('30d')
    await flush()
    expect(hostB.state.snapshotCalls).toEqual([
      { scope: 'orca', range: '7d' },
      { scope: 'orca', range: '30d' }
    ])
    expect(store.all()).toMatchObject({
      epoch: 2,
      range: '30d',
      summary: { scope: 'orca', range: '7d', totalTokens: 800, group: 'b-base-800' },
      failure: null,
      scanState: { isScanning: false }
    })
    gateB30.resolve(
      makeSnapshot(
        'orca',
        '30d',
        600,
        makeScanState({ lastScanStartedAt: 120, lastScanCompletedAt: 20, isScanning: true }),
        'b-cached-600'
      )
    )
    await flush()
    expect(store.all()).toMatchObject({
      summary: { scope: 'orca', range: '30d', totalTokens: 600, group: 'b-cached-600' },
      scanState: { isScanning: true },
      failure: null
    })
    hostB.state.scanState = makeScanState({ lastScanStartedAt: 120, lastScanCompletedAt: 21 })
    refreshB.resolve(hostB.state.scanState)
    await Promise.all([aSelect, bSelect30, bRepeat])
    await flush()
    expect(store.all()).toMatchObject({
      epoch: 2,
      range: '30d',
      summary: { scope: 'orca', range: '30d', totalTokens: 650, group: 'b-fresh-650' },
      failure: null,
      scanState: { isScanning: false, lastScanCompletedAt: 21 }
    })
    expect(hostB.state.refreshCalls).toHaveLength(1)
    cleanupB()
  })

  it('C4 host B without pending A projects cached 7d during its refresh', async () => {
    const store = setupRemoteStore()
    const hostB = createHost({ lastScanCompletedAt: 20 })
    registerRemoteHost('env-b', hostB)
    const gate7 = deferred<RichSnapshot>()
    const refreshB = deferred<ScanState>()
    hostB.respondSnapshot(
      () => makeSnapshot('orca', '30d', 600, hostB.state.scanState, 'b-base-600'),
      () => gate7.promise,
      () => makeSnapshot('orca', '7d', 850, hostB.state.scanState, 'b-fresh-850')
    )
    hostB.respondRefresh(() => {
      hostB.state.scanState = { ...hostB.state.scanState, isScanning: true }
      return refreshB.promise
    })
    store.actions.setHost('env-b')
    await flush()
    const cleanupB = store.actions.observe()
    await waitFor(() => hostB.state.refreshCalls.length === 1, 'B refresh')
    const bSelect7 = store.actions.setRange('7d')
    await flush()
    expect(hostB.state.snapshotCalls).toEqual([
      { scope: 'orca', range: '30d' },
      { scope: 'orca', range: '7d' }
    ])
    gate7.resolve(
      makeSnapshot(
        'orca',
        '7d',
        800,
        makeScanState({ lastScanStartedAt: 110, lastScanCompletedAt: 20, isScanning: true }),
        'b-cached-800'
      )
    )
    await flush()
    expect(store.all()).toMatchObject({
      epoch: 1,
      range: '7d',
      summary: { scope: 'orca', range: '7d', totalTokens: 800, group: 'b-cached-800' },
      scanState: { isScanning: true },
      failure: null
    })
    hostB.state.scanState = makeScanState({ lastScanStartedAt: 110, lastScanCompletedAt: 21 })
    refreshB.resolve(hostB.state.scanState)
    await bSelect7
    await flush()
    expect(store.all()).toMatchObject({
      epoch: 1,
      range: '7d',
      summary: { scope: 'orca', range: '7d', totalTokens: 850, group: 'b-fresh-850' },
      failure: null,
      scanState: { isScanning: false, lastScanCompletedAt: 21 }
    })
    expect(hostB.state.refreshCalls).toHaveLength(1)
    expect(hostB.state.snapshotCalls.map((call) => call.range)).toEqual(['30d', '7d', '7d'])
    cleanupB()
  })
})
