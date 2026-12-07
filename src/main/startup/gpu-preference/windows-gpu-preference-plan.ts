import type { GpuPreference } from '../../../shared/settings/gpu-preference'

/** The full value before Orca first changed it (null = absent), and the full value Orca wrote. */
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
const GPU_PREFERENCE_FLAG = 'gpupreference'

type RegistryFlag = { key: string; value: string | null }

/** GpuPreference flag value Windows Settings > Display > Graphics uses; null leaves the choice to Windows. */
export function windowsGpuPreferenceFlag(preference: GpuPreference): string | null {
  switch (preference) {
    case 'low-power':
      return '1'
    case 'high-performance':
      return '2'
    case 'auto':
      return null
  }
}

/** The value holds ';'-separated flags such as 'SwapEffectUpgradeEnable=1;GpuPreference=2;'. */
function parseFlags(data: string | null): RegistryFlag[] {
  if (data === null) {
    return []
  }
  return data
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      const separator = part.indexOf('=')
      return separator === -1
        ? { key: part, value: null }
        : { key: part.slice(0, separator), value: part.slice(separator + 1) }
    })
}

function serializeFlags(flags: RegistryFlag[]): string | null {
  if (flags.length === 0) {
    return null
  }
  return flags.map(({ key, value }) => (value === null ? `${key};` : `${key}=${value};`)).join('')
}

function isGpuPreferenceFlag(flag: RegistryFlag): boolean {
  return flag.key.trim().toLowerCase() === GPU_PREFERENCE_FLAG
}

export function readGpuPreferenceFlag(data: string | null): string | null {
  return parseFlags(data).find(isGpuPreferenceFlag)?.value ?? null
}

/** Sets or removes only GpuPreference, keeping every other flag; null means nothing is left. */
export function withGpuPreferenceFlag(data: string | null, flag: string | null): string | null {
  const flags = parseFlags(data)
  const index = flags.findIndex(isGpuPreferenceFlag)
  const others = flags.filter((entry) => !isGpuPreferenceFlag(entry))
  if (flag === null) {
    return serializeFlags(others)
  }
  const replacement = { key: index === -1 ? 'GpuPreference' : flags[index].key, value: flag }
  const position = index === -1 ? others.length : index
  return serializeFlags([...others.slice(0, position), replacement, ...others.slice(position)])
}

export function planWindowsGpuPreference(
  preference: GpuPreference,
  current: string | null,
  owned: WindowsGpuPreferenceOwnership | null
): WindowsGpuPreferencePlan {
  const desiredFlag = windowsGpuPreferenceFlag(preference)
  const currentFlag = readGpuPreferenceFlag(current)
  // A GpuPreference changed in Windows Settings since Orca wrote it belongs to the user again.
  const stillOurs = owned !== null && currentFlag === readGpuPreferenceFlag(owned.written)
  if (desiredFlag !== null) {
    if (currentFlag === desiredFlag && current !== null) {
      return {
        action: { kind: 'none' },
        ownership: stillOurs ? { previous: owned.previous, written: current } : null
      }
    }
    const next = withGpuPreferenceFlag(current, desiredFlag) ?? ''
    return {
      action: { kind: 'set', data: next },
      // Only the first overwrite of a user-owned value records it.
      ownership: { previous: stillOurs ? owned.previous : current, written: next }
    }
  }
  if (!stillOurs) {
    return { action: { kind: 'none' }, ownership: null }
  }
  // Restores the original GpuPreference (or its absence) and keeps flags Windows owns.
  const restored = withGpuPreferenceFlag(current, readGpuPreferenceFlag(owned.previous))
  if (restored === current) {
    return { action: { kind: 'none' }, ownership: null }
  }
  return {
    action: restored === null ? { kind: 'delete' } : { kind: 'set', data: restored },
    ownership: null
  }
}

/** Ownership keyed by exe path; null means the file is not a readable state file, so nothing may be written over it. */
export function parseWindowsGpuPreferenceState(
  text: string
): Record<string, WindowsGpuPreferenceOwnership> | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (
    !isRecord(parsed) ||
    parsed.schemeVersion !== STATE_SCHEME_VERSION ||
    !isRecord(parsed.entries)
  ) {
    return null
  }
  const entries: Record<string, WindowsGpuPreferenceOwnership> = {}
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
