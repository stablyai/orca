import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

const PIN_KEY = 'orca:settings:pinned-host'
export const ENVIRONMENT_VALUE_PREFIX = 'environment:'

export function settingsHostFromValue(value: string | null): RuntimeClientTarget | null {
  if (value === 'local') {
    return { kind: 'local' }
  }
  const environmentId = value?.startsWith(ENVIRONMENT_VALUE_PREFIX)
    ? value.slice(ENVIRONMENT_VALUE_PREFIX.length)
    : null
  return environmentId?.trim() ? { kind: 'environment', environmentId } : null
}

export function readPinnedSettingsHost(): string | null {
  try {
    const value = localStorage.getItem(PIN_KEY)
    return settingsHostFromValue(value) ? value : null
  } catch {
    return null
  }
}

export function savePinnedSettingsHost(next: string | null, shown: string | null): string | null {
  if (next === null) {
    // Another window may have pinned a different host since this Settings visit began.
    const current = localStorage.getItem(PIN_KEY)
    if (current !== shown) {
      return settingsHostFromValue(current) ? current : null
    }
    localStorage.removeItem(PIN_KEY)
  } else {
    localStorage.setItem(PIN_KEY, next)
  }
  return next
}
