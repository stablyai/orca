import { describe, expect, it } from 'vitest'
import {
  deferred,
  flush,
  makeScanState,
  makeSnapshot,
  setupRich,
  startFailedForcedSide,
  waitFor,
  type TestRange,
  type TestScope
} from './usage-provider-slice-fixture'

describe('usage provider side projection lifecycle', () => {
  async function runFailureLate(mode: 'range' | 'scope') {
    const ctx = setupRich()
    const sideGate = deferred<ReturnType<typeof makeSnapshot>>()
    const refreshGate = deferred<ReturnType<typeof makeScanState>>()
    const range: TestRange = mode === 'range' ? '7d' : '30d'
    const scope: TestScope = mode === 'range' ? 'orca' : 'all'
    ctx.host.respondSnapshot(
      () => makeSnapshot('orca', '30d', 300, makeScanState(), 'baseline-30d'),
      () => sideGate.promise
    )
    ctx.host.respondRefresh(() => refreshGate.promise)
    const forced = ctx.actions.refresh()
    await waitFor(() => ctx.host.state.refreshCalls.length === 1, 'forced refresh')
    const selection = mode === 'range' ? ctx.actions.setRange('7d') : ctx.actions.setScope('all')
    await waitFor(() => ctx.host.state.snapshotCalls.length === 2, 'side read requested')
    const pending = ctx.all()
    refreshGate.reject(new Error('synthetic catalog unavailable'))
    await forced
    await selection
    await flush()
    const afterFailure = ctx.all()
    sideGate.resolve(
      makeSnapshot(scope, range, 700, makeScanState({ lastScanStartedAt: 111 }), 'side-700')
    )
    await flush()
    const final = ctx.all()
    expect(pending).toMatchObject({
      scope,
      range,
      summary: { scope: 'orca', range: '30d', totalTokens: 300 },
      scanState: { isScanning: true },
      failure: null
    })
    expect(afterFailure).toMatchObject({
      scope,
      range,
      summary: { scope: 'orca', range: '30d', totalTokens: 300 },
      scanState: {
        enabled: true,
        isScanning: false,
        lastScanStartedAt: 100,
        lastScanCompletedAt: 1,
        lastScanError: null
      },
      failure: { terminal: false, read: true, refresh: true, setting: false }
    })
    expect(final.summary).toEqual({ scope, range, totalTokens: 700, group: 'side-700' })
    expect(final.daily).toEqual([{ day: 'd1', totalTokens: 700, group: 'side-700' }])
    expect(final.modelBreakdown).toEqual([{ key: 'm1', totalTokens: 700, group: 'side-700' }])
    expect(final.projectBreakdown).toEqual([{ key: 'p1', totalTokens: 700, group: 'side-700' }])
    expect(final.recentSessions).toEqual([{ sessionId: 's1', totalTokens: 700, group: 'side-700' }])
    expect(final.scanState).toEqual(afterFailure.scanState)
    expect(final.failure).toEqual(afterFailure.failure)
    expect(ctx.host.state.refreshCalls).toHaveLength(1)
    expect(ctx.host.state.snapshotCalls).toEqual([
      { scope: 'orca', range: '30d' },
      { scope, range }
    ])
  }

  it('R1 failure range: late valid cache updates only the data group', async () => {
    await runFailureLate('range')
  })

  it('R1 failure scope: late valid cache updates only the data group', async () => {
    await runFailureLate('scope')
  })

  it('R2-A independent retry: old cache may show before the retry read writes', async () => {
    const ctx = await startFailedForcedSide()
    const baselineGate = deferred<ReturnType<typeof makeSnapshot>>()
    const refreshGate = deferred<ReturnType<typeof makeScanState>>()
    ctx.host.respondSnapshot(
      () => baselineGate.promise,
      () => makeSnapshot('orca', '7d', 800, ctx.host.state.scanState, 'new-800')
    )
    ctx.host.respondRefresh(() => refreshGate.promise)
    const retry = ctx.actions.refresh()
    await waitFor(() => ctx.host.state.snapshotCalls.length === 3, 'retry baseline requested')
    const beforeOld = ctx.all()
    ctx.sideGate.resolve(
      makeSnapshot('orca', '7d', 700, makeScanState({ lastScanStartedAt: 111 }), 'old-700')
    )
    await flush()
    const afterOld = ctx.all()
    expect(afterOld.summary).toEqual({
      scope: 'orca',
      range: '7d',
      totalTokens: 700,
      group: 'old-700'
    })
    expect(afterOld.scanState).toEqual(beforeOld.scanState)
    expect(afterOld.failure).toEqual(beforeOld.failure)
    baselineGate.resolve(
      makeSnapshot('orca', '7d', 800, makeScanState({ lastScanStartedAt: 100 }), 'new-800')
    )
    await flush()
    await waitFor(() => ctx.host.state.refreshCalls.length === 2, 'retry refresh')
    expect(ctx.summary()).toEqual({
      scope: 'orca',
      range: '7d',
      totalTokens: 800,
      group: 'new-800'
    })
    ctx.host.state.scanState = makeScanState({ lastScanStartedAt: 100, lastScanCompletedAt: 2 })
    refreshGate.resolve(ctx.host.state.scanState)
    await retry
    await flush()
    expect(ctx.all()).toMatchObject({
      range: '7d',
      summary: { scope: 'orca', range: '7d', totalTokens: 800, group: 'new-800' },
      failure: null,
      scanState: { isScanning: false, lastScanCompletedAt: 2 }
    })
    expect(ctx.host.state.refreshCalls).toHaveLength(2)
  })

  it('R2-B independent retry: old cache cannot overwrite already-written retry data', async () => {
    const ctx = await startFailedForcedSide()
    const baselineGate = deferred<ReturnType<typeof makeSnapshot>>()
    const refreshGate = deferred<ReturnType<typeof makeScanState>>()
    ctx.host.respondSnapshot(
      () => baselineGate.promise,
      () => makeSnapshot('orca', '7d', 800, ctx.host.state.scanState, 'new-800')
    )
    ctx.host.respondRefresh(() => refreshGate.promise)
    const retry = ctx.actions.refresh()
    await waitFor(() => ctx.host.state.snapshotCalls.length === 3, 'retry baseline requested')
    baselineGate.resolve(
      makeSnapshot('orca', '7d', 800, makeScanState({ lastScanStartedAt: 100 }), 'new-800')
    )
    await flush()
    await waitFor(() => ctx.host.state.refreshCalls.length === 2, 'retry refresh')
    ctx.host.state.scanState = makeScanState({ lastScanStartedAt: 100, lastScanCompletedAt: 2 })
    refreshGate.resolve(ctx.host.state.scanState)
    await retry
    await flush()
    const beforeOld = ctx.all()
    ctx.sideGate.resolve(
      makeSnapshot('orca', '7d', 700, makeScanState({ lastScanStartedAt: 111 }), 'old-700')
    )
    await flush()
    expect(ctx.all()).toEqual(beforeOld)
    expect(beforeOld.summary).toEqual({
      scope: 'orca',
      range: '7d',
      totalTokens: 800,
      group: 'new-800'
    })
    expect(beforeOld.failure).toBeNull()
  })

  it('R3 final fresh data wins when the old side read resolves after post-scan', async () => {
    const ctx = setupRich()
    const sideGate = deferred<ReturnType<typeof makeSnapshot>>()
    const refreshGate = deferred<ReturnType<typeof makeScanState>>()
    ctx.host.respondSnapshot(
      () => makeSnapshot('orca', '30d', 300, makeScanState(), 'baseline-30d'),
      () => sideGate.promise,
      () => makeSnapshot('orca', '7d', 810, ctx.host.state.scanState, 'fresh-810')
    )
    ctx.host.respondRefresh(() => refreshGate.promise)
    const forced = ctx.actions.refresh()
    await waitFor(() => ctx.host.state.refreshCalls.length === 1, 'forced refresh')
    const selection = ctx.actions.setRange('7d')
    await waitFor(() => ctx.host.state.snapshotCalls.length === 2, 'side read requested')
    ctx.host.state.scanState = makeScanState({ lastScanStartedAt: 100, lastScanCompletedAt: 2 })
    refreshGate.resolve(ctx.host.state.scanState)
    await forced
    await selection
    await flush()
    const afterFresh = ctx.all()
    expect(afterFresh).toMatchObject({
      summary: { scope: 'orca', range: '7d', totalTokens: 810, group: 'fresh-810' },
      failure: null,
      scanState: { isScanning: false, lastScanCompletedAt: 2 }
    })
    sideGate.resolve(
      makeSnapshot('orca', '7d', 700, makeScanState({ lastScanStartedAt: 111 }), 'old-700')
    )
    await flush()
    expect(ctx.all()).toEqual(afterFresh)
  })

  it('R4 ordinary scan error stays resolved and late cache does not clear lastScanError', async () => {
    const ctx = setupRich()
    const sideGate = deferred<ReturnType<typeof makeSnapshot>>()
    const refreshGate = deferred<ReturnType<typeof makeScanState>>()
    const errorState = makeScanState({
      isScanning: false,
      lastScanError: 'synthetic scan failure'
    })
    ctx.host.respondSnapshot(
      () => makeSnapshot('orca', '30d', 300, makeScanState(), 'baseline-30d'),
      () => sideGate.promise,
      () => makeSnapshot('orca', '7d', 810, errorState, 'fresh-810')
    )
    ctx.host.respondRefresh(() => refreshGate.promise)
    const forced = ctx.actions.refresh()
    await waitFor(() => ctx.host.state.refreshCalls.length === 1, 'forced refresh')
    const selection = ctx.actions.setRange('7d')
    await waitFor(() => ctx.host.state.snapshotCalls.length === 2, 'side read requested')
    refreshGate.resolve(errorState)
    await forced
    await selection
    await flush()
    const afterScanError = ctx.all()
    expect(afterScanError).toMatchObject({
      summary: { scope: 'orca', range: '7d', totalTokens: 810, group: 'fresh-810' },
      failure: null,
      scanState: { isScanning: false, lastScanError: 'synthetic scan failure' }
    })
    sideGate.resolve(
      makeSnapshot('orca', '7d', 700, makeScanState({ lastScanStartedAt: 111 }), 'old-700')
    )
    await flush()
    expect(ctx.all()).toEqual(afterScanError)
  })

  it('R8 cache failure writes nothing and keeps failure, selector and old data', async () => {
    const ctx = await startFailedForcedSide()
    ctx.sideGate.reject(new Error('cache read failed'))
    await flush()
    expect(ctx.all()).toEqual(ctx.afterFailure)
  })

  it('R9 selection change after failure self-heals and dead side read cannot preempt', async () => {
    const ctx = await startFailedForcedSide()
    const freshGate = deferred<ReturnType<typeof makeScanState>>()
    ctx.host.respondSnapshot(
      () => makeSnapshot('orca', '30d', 900, makeScanState(), 'cached-30d-900'),
      () => makeSnapshot('orca', '30d', 950, ctx.host.state.scanState, 'fresh-30d-950')
    )
    ctx.host.respondRefresh(() => freshGate.promise)
    const select = ctx.actions.setRange('30d')
    await waitFor(() => ctx.host.state.snapshotCalls.length === 3, 'new baseline requested')
    await flush()
    expect(ctx.summary()).toEqual({
      scope: 'orca',
      range: '30d',
      totalTokens: 900,
      group: 'cached-30d-900'
    })
    ctx.sideGate.resolve(
      makeSnapshot('orca', '7d', 700, makeScanState({ lastScanStartedAt: 111 }), 'old-700')
    )
    await flush()
    expect(ctx.summary()).toEqual({
      scope: 'orca',
      range: '30d',
      totalTokens: 900,
      group: 'cached-30d-900'
    })
    ctx.host.state.scanState = makeScanState({ lastScanStartedAt: 100, lastScanCompletedAt: 2 })
    freshGate.resolve(ctx.host.state.scanState)
    await select
    await flush()
    expect(ctx.all()).toMatchObject({
      scope: 'orca',
      range: '30d',
      summary: { scope: 'orca', range: '30d', totalTokens: 950, group: 'fresh-30d-950' },
      failure: null,
      scanState: { isScanning: false, lastScanCompletedAt: 2 }
    })
  })

  it('R10 disconnect keeps late cache out of both data and lifecycle', async () => {
    const ctx = setupRich()
    const sideGate = deferred<ReturnType<typeof makeSnapshot>>()
    const refreshGate = deferred<ReturnType<typeof makeScanState>>()
    ctx.host.respondSnapshot(
      () => makeSnapshot('orca', '30d', 300, makeScanState(), 'baseline-30d'),
      () => sideGate.promise
    )
    ctx.host.respondRefresh(() => refreshGate.promise)
    const forced = ctx.actions.refresh()
    await waitFor(() => ctx.host.state.refreshCalls.length === 1, 'forced refresh')
    const selection = ctx.actions.setRange('7d')
    await waitFor(() => ctx.host.state.snapshotCalls.length === 2, 'side read requested')
    ctx.host.emitConnection(false)
    await flush()
    const afterDisconnect = ctx.all()
    expect(afterDisconnect).toMatchObject({
      summary: { scope: 'orca', range: '30d', totalTokens: 300 },
      scanState: { isScanning: false },
      failure: { refresh: true }
    })
    sideGate.resolve(
      makeSnapshot('orca', '7d', 700, makeScanState({ lastScanStartedAt: 111 }), 'old-700')
    )
    await flush()
    expect(ctx.all()).toEqual(afterDisconnect)
    refreshGate.reject(new Error('synthetic disconnected refresh'))
    await forced
    await selection
    await flush()
    expect(ctx.summary()).toEqual({
      scope: 'orca',
      range: '30d',
      totalTokens: 300,
      group: 'baseline-30d'
    })
  })

  it('C2 cached side returning before refresh rejection is kept', async () => {
    const ctx = setupRich()
    const sideGate = deferred<ReturnType<typeof makeSnapshot>>()
    const refreshGate = deferred<ReturnType<typeof makeScanState>>()
    ctx.host.respondSnapshot(
      () => makeSnapshot('orca', '30d', 300, makeScanState(), 'baseline-30d'),
      () => sideGate.promise
    )
    ctx.host.respondRefresh(() => refreshGate.promise)
    const forced = ctx.actions.refresh()
    await waitFor(() => ctx.host.state.refreshCalls.length === 1, 'forced refresh')
    const selection = ctx.actions.setRange('7d')
    await waitFor(() => ctx.host.state.snapshotCalls.length === 2, 'side read requested')
    sideGate.resolve(makeSnapshot('orca', '7d', 700, makeScanState(), 'early-700'))
    await flush()
    expect(ctx.summary()).toEqual({
      scope: 'orca',
      range: '7d',
      totalTokens: 700,
      group: 'early-700'
    })
    expect(ctx.scan()?.isScanning).toBe(true)
    refreshGate.reject(new Error('synthetic catalog unavailable'))
    await forced
    await selection
    await flush()
    expect(ctx.all()).toMatchObject({
      range: '7d',
      summary: { scope: 'orca', range: '7d', totalTokens: 700, group: 'early-700' },
      scanState: { isScanning: false },
      failure: { terminal: false, read: true, refresh: true, setting: false }
    })
  })

  it('C3 repeated selections coalesce within one refresh operation', async () => {
    const ctx = setupRich()
    const gate7d = deferred<ReturnType<typeof makeSnapshot>>()
    const gate90d = deferred<ReturnType<typeof makeSnapshot>>()
    const refreshGate = deferred<ReturnType<typeof makeScanState>>()
    ctx.host.respondSnapshot(
      () => makeSnapshot('orca', '30d', 300, makeScanState(), 'baseline-30d'),
      () => gate7d.promise,
      () => gate90d.promise,
      () => makeSnapshot('orca', '90d', 950, ctx.host.state.scanState, 'fresh-90d-950')
    )
    ctx.host.respondRefresh(() => refreshGate.promise)
    const forced = ctx.actions.refresh()
    await waitFor(() => ctx.host.state.refreshCalls.length === 1, 'forced refresh')
    const change7d = ctx.actions.setRange('7d')
    await waitFor(() => ctx.host.state.snapshotCalls.length === 2, '7d side requested')
    const change90d = ctx.actions.setRange('90d')
    await flush()
    expect(ctx.host.state.refreshCalls).toHaveLength(1)
    expect(ctx.host.state.snapshotCalls).toEqual([
      { scope: 'orca', range: '30d' },
      { scope: 'orca', range: '7d' }
    ])
    gate7d.resolve(makeSnapshot('orca', '7d', 700, makeScanState(), 'cached-7d-700'))
    await waitFor(() => ctx.host.state.snapshotCalls.length === 3, '90d side requested')
    gate90d.resolve(makeSnapshot('orca', '90d', 900, makeScanState(), 'cached-90d-900'))
    await flush()
    expect(ctx.summary()).toEqual({
      scope: 'orca',
      range: '90d',
      totalTokens: 900,
      group: 'cached-90d-900'
    })
    expect(ctx.scan()?.isScanning).toBe(true)
    ctx.host.state.scanState = makeScanState({ lastScanStartedAt: 100, lastScanCompletedAt: 2 })
    refreshGate.resolve(ctx.host.state.scanState)
    await forced
    await change7d
    await change90d
    await flush()
    expect(ctx.all()).toMatchObject({
      range: '90d',
      summary: { scope: 'orca', range: '90d', totalTokens: 950, group: 'fresh-90d-950' },
      scanState: { isScanning: false, lastScanCompletedAt: 2 }
    })
    expect(ctx.host.state.refreshCalls).toHaveLength(1)
    expect(ctx.host.state.snapshotCalls.map((call) => call.range)).toEqual([
      '30d',
      '7d',
      '90d',
      '90d'
    ])
  })
})
