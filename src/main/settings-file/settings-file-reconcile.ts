import { isDeepStrictEqual } from 'node:util'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import {
  isPortableSettingKey,
  isValidPortableSetting,
  PORTABLE_SETTING_KEYS,
  type PortableSettingKey
} from '../../shared/settings/settings-file/portable-settings'
import type {
  PendingSettingBase,
  SettingsFileState
} from '../../shared/settings/settings-file/settings-file-types'

export type SettingsFileValues = ReadonlyMap<string, unknown>

export type SettingsFileReconciliation = {
  /** Values to apply in memory and to the last known copy. */
  updates: Partial<GlobalSettings>
  state: SettingsFileState
}

function baseFor(values: SettingsFileValues, key: string): PendingSettingBase {
  return values.has(key) ? { base: values.get(key) } : {}
}

function fileUnchangedSince(
  pending: PendingSettingBase,
  values: SettingsFileValues,
  key: string
): boolean {
  return pending.unknownBase === true || isDeepStrictEqual(pending, baseFor(values, key))
}

/**
 * Decides every portable setting from the file. The file wins, and a missing key means the default,
 * except for a pending change made since the file last held a different value for that key.
 */
export function reconcileSettingsFile(args: {
  values: SettingsFileValues
  current: GlobalSettings
  defaults: GlobalSettings
  state: SettingsFileState
}): SettingsFileReconciliation {
  const { values, current, defaults, state } = args
  const governed = new Set(state.governed)
  const pending: Record<string, PendingSettingBase> = {}
  const updates: Record<string, unknown> = {}

  for (const key of PORTABLE_SETTING_KEYS) {
    const waiting = Object.hasOwn(state.pending, key) ? state.pending[key] : undefined
    if (waiting && fileUnchangedSince(waiting, values, key)) {
      // Once the file is readable its value is known, so a later edit to it can win.
      pending[key] = baseFor(values, key)
      continue
    }
    if (values.has(key)) {
      const value = values.get(key)
      if (isValidPortableSetting(key, value) && !isDeepStrictEqual(value, current[key])) {
        updates[key] = value
      }
      continue
    }
    if (isDeepStrictEqual(current[key], defaults[key])) {
      continue
    }
    if (governed.has(key)) {
      updates[key] = defaults[key]
    } else {
      // First time this profile meets the file: keep its choice and copy it in.
      pending[key] = {}
    }
  }
  return {
    updates,
    state: { governed: [...PORTABLE_SETTING_KEYS], pending }
  }
}

/** Keys in the file that have no effect, to explain why. */
export function unusedSettingsFileKeys(values: SettingsFileValues): {
  ignoredKeys: string[]
  invalidKeys: string[]
} {
  const ignoredKeys: string[] = []
  const invalidKeys: string[] = []
  for (const [key, value] of values) {
    if (isPortableSettingKey(key)) {
      if (!isValidPortableSetting(key, value)) {
        invalidKeys.push(key)
      }
    } else if (key !== '$schema') {
      ignoredKeys.push(key)
    }
  }
  return { ignoredKeys, invalidKeys }
}

/** A deleted file is rebuilt from the last known values: losing the file must not lose settings. */
export function rebuildMissingSettingsFile(
  current: GlobalSettings,
  defaults: GlobalSettings
): SettingsFileState {
  const pending: Record<string, PendingSettingBase> = {}
  for (const key of PORTABLE_SETTING_KEYS) {
    if (!isDeepStrictEqual(current[key], defaults[key])) {
      pending[key] = {}
    }
  }
  return { governed: [...PORTABLE_SETTING_KEYS], pending }
}

/** Records settings Orca changed. `values` is null when the file could not be read. */
export function recordPendingSettings(
  state: SettingsFileState,
  previous: GlobalSettings,
  next: GlobalSettings,
  values: SettingsFileValues | null
): SettingsFileState | null {
  const changed = PORTABLE_SETTING_KEYS.filter(
    (key) => !isDeepStrictEqual(previous[key], next[key])
  )
  if (changed.length === 0) {
    return null
  }
  const pending = { ...state.pending }
  for (const key of changed) {
    pending[key] ??= values ? baseFor(values, key) : { unknownBase: true }
  }
  return { ...state, pending }
}

/** What to write for each pending key; `undefined` removes the key. */
export function pendingSettingsFileEdits(
  state: SettingsFileState,
  current: GlobalSettings,
  values: SettingsFileValues
): Map<PortableSettingKey, unknown> {
  const edits = new Map<PortableSettingKey, unknown>()
  for (const key of Object.keys(state.pending)) {
    if (isPortableSettingKey(key) && !isDeepStrictEqual(values.get(key), current[key])) {
      edits.set(key, current[key])
    }
  }
  return edits
}

/** Drops pending keys the file now holds; a key changed again meanwhile waits on the new value. */
export function settlePendingSettings(
  state: SettingsFileState,
  current: GlobalSettings,
  values: SettingsFileValues
): SettingsFileState {
  const pending: Record<string, PendingSettingBase> = {}
  for (const key of Object.keys(state.pending)) {
    if (isPortableSettingKey(key) && !isDeepStrictEqual(values.get(key), current[key])) {
      pending[key] = baseFor(values, key)
    }
  }
  return { ...state, pending }
}

export function readSettingsFileState(settings: GlobalSettings): SettingsFileState {
  const saved: Partial<SettingsFileState> | undefined = settings.settingsFileState
  const pending = saved?.pending
  return {
    governed: Array.isArray(saved?.governed) ? saved.governed : [],
    pending: pending && typeof pending === 'object' && !Array.isArray(pending) ? pending : {},
    ...(saved?.paused === true ? { paused: true } : {})
  }
}
