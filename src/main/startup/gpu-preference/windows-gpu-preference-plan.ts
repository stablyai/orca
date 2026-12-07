import type { GpuPreference } from '../../../shared/settings/gpu-preference'

/** What the value held before Orca first overwrote it (null = absent), and what Orca wrote. */
export type WindowsGpuPreferenceOwnership = {
  previous: string | null
  written: string
}

export type WindowsGpuPreferenceRegistryAction =
  | { kind: 'none' }
  | { kind: 'set'; data: string }
  | { kind: 'delete' }

export type WindowsGpuPreferencePlan = {
  action: WindowsGpuPreferenceRegistryAction
  /** Ownership to keep for this exe after the action; null forgets it. */
  ownership: WindowsGpuPreferenceOwnership | null
}

const STATE_SCHEME_VERSION = 1

/** Data format of HKCU\Software\Microsoft\DirectX\UserGpuPreferences (Settings > Display > Graphics). */
export function windowsGpuPreferenceRegistryData(preference: GpuPreference): string | null {
  switch (preference) {
    case 'low-power':
      return 'GpuPreference=1;'
    case 'high-performance':
      return 'GpuPreference=2;'
    case 'auto':
      return null
  }
}

export function planWindowsGpuPreference(
  preference: GpuPreference,
  current: string | null,
  owned: WindowsGpuPreferenceOwnership | null
): WindowsGpuPreferencePlan {
  const desired = windowsGpuPreferenceRegistryData(preference)
  if (desired !== null) {
    if (current === desired) {
      return { action: { kind: 'none' }, ownership: owned && { ...owned, written: desired } }
    }
    // Only the first overwrite records the user's original value.
    return {
      action: { kind: 'set', data: desired },
      ownership: { previous: owned ? owned.previous : current, written: desired }
    }
  }
  if (owned === null || current !== owned.written) {
    // Never ours, or changed in Windows Settings since we wrote it: leave the user's value alone.
    return { action: { kind: 'none' }, ownership: null }
  }
  return {
    action: owned.previous === null ? { kind: 'delete' } : { kind: 'set', data: owned.previous },
    ownership: null
  }
}

/** Ownership keyed by exe path; malformed entries are dropped so a bad file cannot block restores of good ones. */
export function parseWindowsGpuPreferenceState(
  text: string
): Record<string, WindowsGpuPreferenceOwnership> {
  const entries: Record<string, WindowsGpuPreferenceOwnership> = {}
  try {
    const parsed: unknown = JSON.parse(text)
    if (!isRecord(parsed) || parsed.schemeVersion !== STATE_SCHEME_VERSION) {
      return entries
    }
    if (!isRecord(parsed.entries)) {
      return entries
    }
    for (const [exePath, entry] of Object.entries(parsed.entries)) {
      if (
        exePath.length > 0 &&
        isRecord(entry) &&
        (entry.previous === null || typeof entry.previous === 'string') &&
        typeof entry.written === 'string'
      ) {
        entries[exePath] = { previous: entry.previous, written: entry.written }
      }
    }
  } catch {
    // Unreadable state means Orca owns nothing it can safely restore.
  }
  return entries
}

export function serializeWindowsGpuPreferenceState(
  entries: Record<string, WindowsGpuPreferenceOwnership>
): string {
  return JSON.stringify({ schemeVersion: STATE_SCHEME_VERSION, entries })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
