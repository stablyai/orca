import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { AppState } from '../../types'
import type { AppRailPreview } from './ui-slice-contract-contextual'

// A successful Settings edit supersedes an earlier preview choice, never a newer one.
export function reconcileAppRailPreview(
  state: AppState,
  atWrite: AppRailPreview,
  updates: Partial<GlobalSettings>
): Pick<AppState, 'appRailPreview'> {
  const preview = state.appRailPreview
  if (!preview || preview.history !== atWrite.history) {
    return state
  }
  const entries = Object.entries(preview.preferences)
  const remaining = entries.filter(
    ([key]) =>
      !Object.hasOwn(updates, key) ||
      atWrite.preferenceEdits.get(key) !== preview.preferenceEdits.get(key)
  )
  return remaining.length === entries.length
    ? state
    : { appRailPreview: { ...preview, preferences: Object.fromEntries(remaining) } }
}

const pending = new WeakMap<AppRailPreview['history'], Set<Promise<void>>>()

export function trackAppRailSettingsWrite(
  set: (update: (state: AppState) => Pick<AppState, 'appRailPreview'>) => void,
  preview: AppRailPreview,
  updates: Partial<GlobalSettings>,
  write: Promise<void>
): Promise<void> {
  if (!Object.keys(preview.preferences).some((key) => Object.hasOwn(updates, key))) {
    return write
  }
  const writes = pending.get(preview.history) ?? new Set<Promise<void>>()
  pending.set(preview.history, writes)
  const result = write.then(() => {
    set((state) => reconcileAppRailPreview(state, preview, updates))
  })
  writes.add(result)
  return result.finally(() => writes.delete(result))
}

export async function waitForAppRailSettingsWrites(preview: AppRailPreview): Promise<void> {
  const writes = pending.get(preview.history)
  while (writes?.size) {
    await Promise.allSettled(writes)
  }
}

// A fenced reply may have committed or rolled back. A full fetch would cancel newer host changes.
export async function refreshAppRailSettings(
  set: (update: (state: AppState) => Partial<AppState>) => void,
  before: GlobalSettings | null,
  updates: Partial<GlobalSettings>
): Promise<void> {
  if (!before) {
    return
  }
  const saved = await window.api.settings.get()
  set((state) => {
    if (!state.settings) {
      return state
    }
    const settings = { ...state.settings }
    for (const key of [
      'experimentalAppRail',
      'experimentalActivityCenter',
      'appRailAutoHide',
      'showTasksButton',
      'showAutomationsButton',
      'showArtifactsButton',
      'showSkillsButton',
      'showPluginsButton',
      'showMobileButton'
    ] as const) {
      if (!Object.hasOwn(updates, key) || before[key] !== settings[key]) {
        continue
      }
      const value = saved[key]
      if (value !== undefined) {
        settings[key] = value
      } else {
        delete settings[key]
      }
    }
    return { settings }
  })
}
