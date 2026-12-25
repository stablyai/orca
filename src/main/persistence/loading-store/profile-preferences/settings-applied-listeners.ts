import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

export type SettingsAppliedListener = (previous: GlobalSettings, next: GlobalSettings) => void

/** A failing listener never blocks the settings write it observes. */
export function notifySettingsApplied(
  runtime: {
    readonly state: { settings: GlobalSettings }
    readonly settingsAppliedListeners: ReadonlySet<SettingsAppliedListener>
  },
  previous: GlobalSettings
): void {
  const next = runtime.state.settings
  if (next === previous) {
    return
  }
  for (const listener of runtime.settingsAppliedListeners) {
    try {
      listener(previous, next)
    } catch (error) {
      console.error('[persistence] A settings listener failed:', error)
    }
  }
}
