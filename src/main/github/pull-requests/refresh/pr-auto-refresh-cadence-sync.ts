import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import {
  effectivePRAutoRefreshCadence,
  getPRAutoRefreshCadence,
  setPRAutoRefreshCadence
} from '../../../../shared/source-control/hosted-review/review-refresh-policy'
import { retimePRRefreshesForCadence, setPRRefreshPrivacySettings } from './pr-refresh-coordinator'

/** Apply this host's PR auto-refresh setting to every main-process poller, now and on change.
 *  Runs for desktop and headless `orca serve` alike, so an operator can cap a shared box. */
export function syncPRAutoRefreshCadence(
  store: Pick<RuntimeStore, 'getSettings' | 'onSettingsChanged'> | null
): void {
  if (!store?.getSettings) {
    return
  }
  setPRRefreshPrivacySettings(() => store.getSettings())
  setPRAutoRefreshCadence(effectivePRAutoRefreshCadence(store.getSettings()))
  store.onSettingsChanged?.((updates, settings) => {
    if (!('prAutoRefresh' in updates) && !('privacyModeEnabled' in updates)) {
      return
    }
    const before = getPRAutoRefreshCadence()
    setPRAutoRefreshCadence(effectivePRAutoRefreshCadence(settings))
    if (getPRAutoRefreshCadence() !== before || 'privacyModeEnabled' in updates) {
      retimePRRefreshesForCadence()
    }
  })
}
