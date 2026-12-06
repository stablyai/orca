import { installWindowVisibilityTimeoutPoller } from '../../lib/window-activity/window-visibility-timeout-poller'
import type { UsageHistoryProvider } from '../../../../shared/usage-history-types'
import type { UsageHistorySnapshot } from '../../../../shared/usage-history-rpc'
import type { BackendConnectionPurpose } from '../../../../shared/backend/backend-service-contract'
import type { UsageHistorySource } from './usage-history-source-state'

type ScanState = Pick<
  UsageHistorySnapshot['scanState'],
  'enabled' | 'isScanning' | 'lastScanStartedAt' | 'lastScanCompletedAt' | 'lastScanError'
>

export type UsageHistoryScanObservation = {
  isCurrent: () => boolean
  providers: Map<
    UsageHistoryProvider,
    {
      api: { getScanState?: (purpose?: BackendConnectionPurpose) => Promise<ScanState | undefined> }
      read: () => Promise<unknown>
      update: (patch: Partial<UsageHistorySource>) => void
    }
  >
}

/** Observe the host's existing scan without waiting for its long refresh reply. */
export function observeUsageHistoryScans(options: {
  current: () => UsageHistoryScanObservation | null
  sources: () => UsageHistorySource[]
  hasCommand: () => boolean
  refreshStale: () => void
}): ReturnType<typeof installWindowVisibilityTimeoutPoller> {
  let lastAutomaticRefresh = Date.now()
  return installWindowVisibilityTimeoutPoller({
    getDelayMs: () =>
      options.hasCommand() || options.sources().some((source) => source.isScanning)
        ? 1_000
        : 30_000,
    run: async () => {
      const observation = options.current()
      if (!observation?.isCurrent()) {
        return
      }
      await Promise.all(
        [...observation.providers].map(async ([provider, entry]) => {
          try {
            const state = await entry.api.getScanState?.('recovery')
            if (!state || !observation.isCurrent()) {
              return
            }
            const source = options.sources().find((source) => source.provider === provider)
            entry.update({
              enabled: state.enabled,
              isScanning: state.isScanning,
              lastScanStartedAt: state.lastScanStartedAt,
              lastScanCompletedAt: state.lastScanCompletedAt,
              error: state.lastScanError
            })
            if (
              source?.status !== 'ready' ||
              source.lastScanCompletedAt !== state.lastScanCompletedAt ||
              (source.isScanning && !state.isScanning)
            ) {
              await entry.read()
            }
          } catch {
            // A transient status read must not erase the last completed history or stop its scan.
          }
        })
      )
      if (
        observation.isCurrent() &&
        !options.hasCommand() &&
        options.sources().some((source) => source.enabled) &&
        Date.now() - lastAutomaticRefresh >= 60_000
      ) {
        lastAutomaticRefresh = Date.now()
        options.refreshStale()
      }
    }
  })
}
