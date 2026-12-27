import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { observe } from '../profile-writing/profile-write-listeners'

export type SettingsAppliedListener = (previous: GlobalSettings, next: GlobalSettings) => void
export type SettingsChangedListener = (
  updates: Partial<GlobalSettings>,
  settings: GlobalSettings,
  originWebContentsId?: number
) => void

export class SettingsListeners {
  private readonly applied = new Set<SettingsAppliedListener>()
  private readonly changed = new Set<SettingsChangedListener>()

  onApplied(listener: SettingsAppliedListener): () => void {
    return observe(this.applied, listener)
  }

  onChanged(listener: SettingsChangedListener): () => void {
    return observe(this.changed, listener)
  }

  /** A failing listener never blocks the settings write it observes. */
  settingsApplied(previous: GlobalSettings, next: GlobalSettings): void {
    if (next === previous) {
      return
    }
    for (const listener of this.applied) {
      try {
        listener(previous, next)
      } catch (error) {
        console.error('[persistence] A settings listener failed:', error)
      }
    }
  }

  /** Reads the settings once per listener, since an earlier one may have changed them. */
  settingsChanged(
    updates: Partial<GlobalSettings>,
    readSettings: () => GlobalSettings,
    originWebContentsId?: number
  ): void {
    for (const listener of this.changed) {
      listener(updates, readSettings(), originWebContentsId)
    }
  }
}
