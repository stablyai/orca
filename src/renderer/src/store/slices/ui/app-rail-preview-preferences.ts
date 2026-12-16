import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { AppState } from '../../types'
import type { AppRailPreview } from './ui-slice-contract-contextual'

// A successful Settings edit supersedes an earlier preview choice, never a newer one.
function reconcileAppRailPreview(
  state: AppState,
  atWrite: AppRailPreview,
  updates: Partial<GlobalSettings>
): Pick<AppState, 'appRailPreview'> {
  const preview = state.appRailPreview
  if (!preview || preview.saving || preview.history !== atWrite.history) {
    return state
  }
  const before = new Map(Object.entries(atWrite.preferences))
  const entries = Object.entries(preview.preferences)
  const remaining = entries.filter(
    ([key, value]) => !Object.hasOwn(updates, key) || before.get(key) !== value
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
