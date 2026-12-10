import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  effectivePRAutoRefreshCadence,
  setPRAutoRefreshCadence
} from '../../../../../shared/source-control/hosted-review/review-refresh-policy'

type CadenceState = {
  settings: Pick<GlobalSettings, 'prAutoRefresh' | 'privacyModeEnabled'> | null
}

type CadenceStoreHost = {
  getState: () => CadenceState
  subscribe: (listener: (state: CadenceState, previous: CadenceState) => void) => () => void
}

/** Every renderer review scheduler reads the shared cadence; set it before their own subscribers
 *  recompute targets on the same settings change. */
export function installPRAutoRefreshCadenceObserver(store: CadenceStoreHost): void {
  setPRAutoRefreshCadence(effectivePRAutoRefreshCadence(store.getState().settings))
  store.subscribe((state, previous) => {
    const nextCadence = effectivePRAutoRefreshCadence(state.settings)
    if (nextCadence !== effectivePRAutoRefreshCadence(previous.settings)) {
      setPRAutoRefreshCadence(nextCadence)
    }
  })
}
