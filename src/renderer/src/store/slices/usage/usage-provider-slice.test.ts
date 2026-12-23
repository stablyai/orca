import { describe, expect, it, vi } from 'vitest'
import { createUsageProviderSlice } from './usage-provider-slice'

type Range = '7d' | '30d'
type TestState = Record<string, unknown>
type ScanState = {
  enabled: boolean
  isScanning: boolean
  lastScanStartedAt: number | null
  lastScanCompletedAt: number | null
  lastScanError: string | null
  hasAnyTestData: boolean
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the slice reads and writes only the test fields this store holds.
const loose = <T>(value: unknown): T => value as T

function setup() {
  // The backend has not marked its scan running yet, so reads report no scan in progress.
  const backend = { lastScanCompletedAt: 1, totalTokens: 100 }
  const scanState = (): ScanState => ({
    enabled: true,
    isScanning: false,
    lastScanStartedAt: null,
    lastScanCompletedAt: backend.lastScanCompletedAt,
    lastScanError: null,
    hasAnyTestData: true
  })
  let finishScan: () => void = () => {}
  const api = {
    getScanState: vi.fn(async () => scanState()),
    setEnabled: vi.fn(async () => scanState()),
    refresh: vi.fn(
      () =>
        new Promise<ScanState>((resolve) => {
          finishScan = () => {
            backend.lastScanCompletedAt = 2
            backend.totalTokens = 500
            resolve(scanState())
          }
        })
    ),
    getSnapshot: vi.fn(async ({ range }: { range: Range }) => ({
      scanState: scanState(),
      summary: { range, totalTokens: backend.totalTokens },
      daily: [],
      modelBreakdown: [],
      projectBreakdown: [],
      recentSessions: []
    }))
  }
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
      getApi: () => api,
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
  const summary = () => loose<{ range: Range; totalTokens: number } | null>(state.testUsageSummary)
  const shownScanState = () => loose<ScanState | null>(state.testUsageScanState)
  return { api, slice, summary, shownScanState, finishScan: () => finishScan() }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('usage provider range while a scan runs', () => {
  it('shows the newly selected range from cached data before the scan finishes', async () => {
    const { api, slice, summary, shownScanState, finishScan } = setup()
    const first = slice.fetchTestUsage()
    await settle()
    expect(api.refresh).toHaveBeenCalledTimes(1)
    expect(summary()).toEqual({ range: '30d', totalTokens: 100 })

    void slice.setTestUsageRange('7d')
    await settle()
    expect(summary()).toEqual({ range: '7d', totalTokens: 100 })

    finishScan()
    await first
    expect(api.refresh).toHaveBeenCalledTimes(1)
    expect(summary()).toEqual({ range: '7d', totalTokens: 500 })
    expect(shownScanState()).toMatchObject({ isScanning: false, lastScanCompletedAt: 2 })
  })

  it('keeps a forced refresh shown as scanning when the range changes mid-scan', async () => {
    const { api, slice, summary, shownScanState, finishScan } = setup()
    const first = slice.refreshTestUsage()
    await settle()
    expect(shownScanState()?.isScanning).toBe(true)

    void slice.setTestUsageRange('7d')
    await settle()
    expect(summary()).toEqual({ range: '7d', totalTokens: 100 })
    expect(shownScanState()?.isScanning).toBe(true)

    finishScan()
    await first
    expect(api.refresh).toHaveBeenCalledTimes(1)
    expect(summary()).toEqual({ range: '7d', totalTokens: 500 })
    expect(shownScanState()).toMatchObject({ isScanning: false, lastScanCompletedAt: 2 })
  })
})
