import { createUsageProviderSlice } from './usage-provider-slice'

export type TestScope = 'orca' | 'all'
export type TestRange = '7d' | '30d' | '90d' | 'all'
export type ScanState = {
  enabled: boolean
  isScanning: boolean
  lastScanStartedAt: number | null
  lastScanCompletedAt: number | null
  lastScanError: string | null
  hasAnyTestData: boolean
}
export type TestFailure = {
  terminal: boolean
  read: boolean
  refresh: boolean
  setting: boolean
}
export type RichSummary = {
  scope: TestScope
  range: TestRange
  totalTokens: number
  group: string
}
export type RichSnapshot = {
  scanState: ScanState
  summary: RichSummary
  daily: { day: string; totalTokens: number; group: string }[]
  modelBreakdown: { key: string; totalTokens: number; group: string }[]
  projectBreakdown: { key: string; totalTokens: number; group: string }[]
  recentSessions: { sessionId: string; totalTokens: number; group: string }[]
}
export type SnapshotArgs = { scope: TestScope; range: TestRange; limit?: number }
export type SnapshotResponder = (args: SnapshotArgs) => Promise<RichSnapshot> | RichSnapshot
export type RefreshResponder = (args?: { force?: boolean }) => Promise<ScanState> | ScanState
export type ConnectionListener = (
  connected: boolean,
  detail?: { initial?: boolean; unavailable?: boolean }
) => void
export type TestState = Record<string, unknown>

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test state carries only the slice fields the suite drives.
export const loose = <T>(value: unknown): T => value as T

export function makeScanState(overrides: Partial<ScanState> = {}): ScanState {
  return {
    enabled: true,
    isScanning: false,
    lastScanStartedAt: 100,
    lastScanCompletedAt: 1,
    lastScanError: null,
    hasAnyTestData: true,
    ...overrides
  }
}

export function makeSnapshot(
  scope: TestScope,
  range: TestRange,
  totalTokens: number,
  state: ScanState = makeScanState(),
  group = `${scope}:${range}:${totalTokens}`
): RichSnapshot {
  return {
    scanState: state,
    summary: { scope, range, totalTokens, group },
    daily: [{ day: 'd1', totalTokens, group }],
    modelBreakdown: [{ key: 'm1', totalTokens, group }],
    projectBreakdown: [{ key: 'p1', totalTokens, group }],
    recentSessions: [{ sessionId: 's1', totalTokens, group }]
  }
}

export function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

export async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await settle()
  }
}

export async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (predicate()) {
      return
    }
    await settle()
  }
  throw new Error(`timed out waiting for ${label}`)
}

export function createHost(initial: Partial<ScanState> = {}) {
  const snapshotQueue: SnapshotResponder[] = []
  const refreshQueue: RefreshResponder[] = []
  const listeners = new Set<ConnectionListener>()
  const snapshotCalls: SnapshotArgs[] = []
  const refreshCalls: ({ force?: boolean } | undefined)[] = []
  const state = {
    scanState: makeScanState(initial),
    snapshotCalls,
    refreshCalls,
    scanStateCalls: 0
  }
  return {
    state,
    respondSnapshot: (...responders: SnapshotResponder[]): void => {
      snapshotQueue.push(...responders)
    },
    respondRefresh: (...responders: RefreshResponder[]): void => {
      refreshQueue.push(...responders)
    },
    emitConnection: (
      connected: boolean,
      detail?: { initial?: boolean; unavailable?: boolean }
    ): void => {
      for (const listener of listeners) {
        listener(connected, detail)
      }
    },
    api: {
      getScanState: async (): Promise<ScanState> => {
        state.scanStateCalls++
        return state.scanState
      },
      setEnabled: async (args: { enabled: boolean }): Promise<ScanState> => {
        state.scanState = { ...state.scanState, enabled: args.enabled }
        return state.scanState
      },
      refresh: async (args?: { force?: boolean }): Promise<ScanState> => {
        state.refreshCalls.push(args)
        const responder = refreshQueue.shift()
        if (!responder) {
          throw new Error('unexpected refresh')
        }
        return await responder(args)
      },
      getSnapshot: async (args: SnapshotArgs): Promise<RichSnapshot> => {
        state.snapshotCalls.push({ scope: args.scope, range: args.range })
        const responder = snapshotQueue.shift()
        if (!responder) {
          throw new Error(`unexpected snapshot ${args.scope}/${args.range}`)
        }
        return await responder(args)
      },
      onConnectionChanged: (listener: ConnectionListener): (() => void) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }
    }
  }
}

export type FakeHost = ReturnType<typeof createHost>

export function setupRich() {
  const host = createHost()
  let state: TestState = { statsHost: null, statsHostEpoch: 0 }
  const set = (patch: TestState): void => {
    state = { ...state, ...patch }
  }
  const create = createUsageProviderSlice(
    loose<Parameters<typeof createUsageProviderSlice>[0]>({
      prefix: 'test',
      name: 'Test',
      initialScope: 'orca',
      initialRange: '30d',
      getApi: () => host.api,
      hasCachedData: () => true
    })
  )
  const slice = loose<Record<string, (value?: unknown) => Promise<void>>>(
    create(
      loose(set),
      loose(() => state),
      loose({})
    )
  )
  set(slice)
  const all = () => ({
    scope: loose<TestScope>(state.testUsageScope),
    range: loose<TestRange>(state.testUsageRange),
    summary: loose<RichSummary | null>(state.testUsageSummary),
    daily: loose<RichSnapshot['daily']>(state.testUsageDaily),
    modelBreakdown: loose<RichSnapshot['modelBreakdown']>(state.testUsageModelBreakdown),
    projectBreakdown: loose<RichSnapshot['projectBreakdown']>(state.testUsageProjectBreakdown),
    recentSessions: loose<RichSnapshot['recentSessions']>(state.testUsageRecentSessions),
    scanState: loose<ScanState | null>(state.testUsageScanState),
    failure: loose<TestFailure | null>(state.testUsageFailure)
  })
  return {
    host,
    all,
    summary: () => all().summary,
    scan: () => all().scanState,
    failure: () => all().failure,
    actions: {
      fetch: () => slice.fetchTestUsage(),
      refresh: () => slice.refreshTestUsage(),
      setRange: (range: TestRange) => slice.setTestUsageRange(range),
      setScope: (scope: TestScope) => slice.setTestUsageScope(scope)
    }
  }
}

export async function startFailedForcedSide() {
  const ctx = setupRich()
  const sideGate = deferred<RichSnapshot>()
  const refreshGate = deferred<ScanState>()
  ctx.host.respondSnapshot(
    () =>
      makeSnapshot(
        'orca',
        '30d',
        300,
        makeScanState({ lastScanStartedAt: 100 }),
        'baseline-30d-300'
      ),
    () => sideGate.promise
  )
  ctx.host.respondRefresh(() => refreshGate.promise)
  const forced = ctx.actions.refresh()
  await waitFor(() => ctx.host.state.refreshCalls.length === 1, 'forced refresh')
  const selection = ctx.actions.setRange('7d')
  await waitFor(() => ctx.host.state.snapshotCalls.length === 2, 'side snapshot requested')
  const pending = ctx.all()
  refreshGate.reject(new Error('synthetic catalog unavailable'))
  await forced
  await selection
  await flush()
  return { ...ctx, sideGate, refreshGate, pending, afterFailure: ctx.all() }
}
