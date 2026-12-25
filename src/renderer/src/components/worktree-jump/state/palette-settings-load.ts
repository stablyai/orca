import type { SettingsNavSection } from '@/components/settings/navigation/settings-navigation-types'
import { memoizeSuccessfulLoad } from '../../../../../shared/concurrency/memoize-successful-load'
import { sharedPromiseSettlementWaiters } from '../../../../../shared/concurrency/promise-settlement-waiters'

export type PaletteSettingsState =
  | SettingsNavSection[]
  | 'loading'
  | 'slow'
  | 'failed'
  | 'timed-out'
  | 'retrying'

const SETTINGS_TIMEOUT_MS = 2000

// A timeout ends this opening's wait. The ESM import can still settle for a later wait.
export function createPaletteSettingsLoader<T>(load: () => Promise<T>) {
  const getModule = memoizeSuccessfulLoad(load)
  return async (signal: AbortSignal) => {
    let timedOut = false
    try {
      const module = await sharedPromiseSettlementWaiters(getModule()).wait({
        signal,
        timeoutMs: SETTINGS_TIMEOUT_MS,
        onAbandon: (reason) => {
          timedOut = reason === 'timeout'
        }
      })
      return { status: 'loaded', module } as const
    } catch {
      if (signal.aborted) {
        return null
      }
      return { status: timedOut ? 'timed-out' : 'failed' } as const
    }
  }
}
