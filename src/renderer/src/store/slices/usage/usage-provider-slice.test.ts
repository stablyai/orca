import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildUsageOverview } from '../../../components/stats/usage-overview-model'
import { createTestStore } from '../../testing/app-store-test-fixture'

/** Behaves like the main-process store: disabling keeps cached rows and a running scan. */
function createUsageBackend(totalTokens: number) {
  let enabled = true
  let scan: PromiseWithResolvers<void> | null = null
  const scanState = () => ({
    enabled,
    isScanning: scan !== null,
    lastScanStartedAt: 1,
    lastScanCompletedAt: 2,
    lastScanError: null
  })
  return {
    getScanState: vi.fn(async () => scanState()),
    setEnabled: vi.fn(async (args: { enabled: boolean }) => {
      enabled = args.enabled
      return scanState()
    }),
    getSnapshot: vi.fn(async () => ({
      scanState: scanState(),
      summary: { totalTokens, inputTokens: totalTokens, outputTokens: 0, cachedInputTokens: 0 },
      daily: [],
      modelBreakdown: [],
      projectBreakdown: [],
      recentSessions: []
    })),
    refresh: vi.fn(async () => {
      if (enabled) {
        scan ??= Promise.withResolvers<void>()
        await scan.promise
      }
      return scanState()
    }),
    finishScan(): void {
      scan?.resolve()
      scan = null
    }
  }
}

function setup() {
  const codex = createUsageBackend(100)
  const openCode = createUsageBackend(20)
  vi.stubGlobal('window', { api: { codexUsage: codex, openCodeUsage: openCode } })
  const store = createTestStore()
  const overview = () => {
    const state = store.getState()
    const empty = { scanState: null, summary: null, daily: [] }
    return buildUsageOverview({
      claude: empty,
      codex: {
        scanState: state.codexUsageScanState,
        summary: state.codexUsageSummary,
        daily: state.codexUsageDaily
      },
      opencode: {
        scanState: state.openCodeUsageScanState,
        summary: state.openCodeUsageSummary,
        daily: state.openCodeUsageDaily
      },
      muse: empty
    })
  }
  return { codex, openCode, store, overview }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('usage tracking toggled while a fetch is in flight', () => {
  it('keeps a provider off and out of the totals when its scan finishes later', async () => {
    const { codex, openCode, store, overview } = setup()
    const other = store.getState().fetchOpenCodeUsage()
    await vi.waitFor(() => expect(openCode.refresh).toHaveBeenCalled())
    openCode.finishScan()
    await other
    const scanning = store.getState().fetchCodexUsage()
    await vi.waitFor(() => expect(codex.refresh).toHaveBeenCalled())
    expect(overview().totalTokens).toBe(120)

    await store.getState().setCodexUsageEnabled(false)
    expect(overview().totalTokens).toBe(20)
    expect(store.getState().codexUsageScanState?.isScanning).toBe(false)

    codex.finishScan()
    await scanning
    expect(store.getState().codexUsageScanState?.enabled).toBe(false)
    expect(overview().totalTokens).toBe(20)
    expect(store.getState().codexUsageFailure).toBeNull()

    const enabling = store.getState().setCodexUsageEnabled(true)
    await vi.waitFor(() => expect(codex.refresh).toHaveBeenCalledTimes(2))
    codex.finishScan()
    await enabling
    expect(store.getState().codexUsageScanState).toMatchObject({
      enabled: true,
      isScanning: false
    })
    expect(overview().totalTokens).toBe(120)
  })

  it('ignores an enabled answer that arrives after the switch went off', async () => {
    const { codex, store, overview } = setup()
    const stale = await codex.getSnapshot()
    const late = Promise.withResolvers<typeof stale>()
    codex.getSnapshot.mockReturnValueOnce(late.promise)
    const reading = store.getState().fetchCodexUsage()
    await vi.waitFor(() => expect(codex.getSnapshot).toHaveBeenCalledTimes(2))

    await store.getState().setCodexUsageEnabled(false)
    late.resolve(stale)
    await reading

    expect(store.getState().codexUsageScanState?.enabled).toBe(false)
    expect(overview().totalTokens).toBe(0)
  })
})
