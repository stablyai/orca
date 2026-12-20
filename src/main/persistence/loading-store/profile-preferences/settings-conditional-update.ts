import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { StoreRuntimeState } from '../store-runtime-state'

export function assertSettingsUpdateApplied(applied: boolean, rejectIfSkipped?: boolean): void {
  if (!applied && rejectIfSkipped) {
    throw new Error('Settings update was superseded before it could be saved.')
  }
}

export function publishLiveChanges(
  runtime: Pick<StoreRuntimeState, 'state'>,
  changed: readonly [string, unknown][],
  notifyListeners: boolean | undefined,
  originWebContentsId: number | undefined,
  notify: (updates: Partial<GlobalSettings>, originWebContentsId?: number) => void
): void {
  if (notifyListeners && changed.length) {
    const live = new Map(Object.entries(runtime.state.settings))
    const matches = changed.filter(([key, value]) => Object.is(live.get(key), value))
    if (matches.length) {
      notify(Object.fromEntries(matches), originWebContentsId)
    }
  }
}
