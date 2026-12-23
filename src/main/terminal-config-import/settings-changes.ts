import { structuralValuesEqualIgnoringUndefined } from '../../shared/collections/structural-value-equality'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'

// An unset object setting already matches an import that clears it.
function emptyLike(value: unknown): unknown {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? {} : undefined
}

/** The part of an imported settings patch that would actually change the current settings. */
export function settingsChanges(
  current: GlobalSettings,
  patch: Partial<GlobalSettings>
): Partial<GlobalSettings> {
  const currentValues = new Map<string, unknown>(Object.entries(current))
  return Object.fromEntries(
    Object.entries(patch).filter(
      ([key, value]) =>
        value !== undefined &&
        // Persisting drops undefined props, so they compare as missing keys.
        !structuralValuesEqualIgnoringUndefined(currentValues.get(key) ?? emptyLike(value), value)
    )
  )
}
