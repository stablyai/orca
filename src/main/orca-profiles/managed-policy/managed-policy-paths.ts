import { posix } from 'node:path'
import {
  WINDOWS_REG_DWORD,
  WINDOWS_REG_EXPAND_SZ,
  WINDOWS_REG_MULTI_SZ,
  WINDOWS_REG_SZ,
  type WindowsNativeRegistryValue
} from '../../windows/windows-native-registry'

export const MACOS_MANAGED_PREFERENCES_BUNDLE_ID = 'com.stablyai.orca'
export const MACOS_MANAGED_PREFERENCES_DIR = '/Library/Managed Preferences'
export const WINDOWS_MANAGED_POLICY_REG_KEY = 'HKLM\\SOFTWARE\\Policies\\StablyAI\\Orca'
export const LINUX_MANAGED_POLICY_PATH = '/etc/orca/managed-policy.json'

/** Machine-level Managed Preferences take precedence over user-level Managed Preferences. */
export function getMacOsManagedPreferencesPaths(username: string | undefined): string[] {
  const plistName = `${MACOS_MANAGED_PREFERENCES_BUNDLE_ID}.plist`
  const paths = [posix.join(MACOS_MANAGED_PREFERENCES_DIR, plistName)]
  const cleanUser = username?.trim()
  if (cleanUser && !cleanUser.includes('/') && !cleanUser.includes('\\') && cleanUser !== '..') {
    paths.push(posix.join(MACOS_MANAGED_PREFERENCES_DIR, cleanUser, plistName))
  }
  return paths
}

function normalizeHklmKeyPath(keyPath: string): string {
  return keyPath
    .trim()
    .replace(/^HKEY_LOCAL_MACHINE\\/i, 'hklm\\')
    .replace(/^HKLM\\/i, 'hklm\\')
    .toLowerCase()
}

/** Checks whether `reg.exe query` stdout lists an unindented HKLM subkey path for `subkeyName` (and exact `parentKey` when provided). */
export function hasWindowsSubkey(stdout: string, subkeyName: string, parentKey?: string): boolean {
  const expectedPath = parentKey
    ? `${normalizeHklmKeyPath(parentKey)}\\${subkeyName.toLowerCase()}`
    : null
  const suffix = `\\${subkeyName.toLowerCase()}`
  for (const rawLine of stdout.split(/\r?\n/)) {
    // Registry value lines in `reg.exe query` are indented; key paths start at column 0.
    if (/^\s/.test(rawLine)) {
      continue
    }
    const line = rawLine.trimEnd()
    if (!/^(?:HKEY_LOCAL_MACHINE|HKLM)\\/i.test(line) || /\s+REG_[A-Z0-9_]+(?:\s|$)/i.test(line)) {
      continue
    }
    const normalized = normalizeHklmKeyPath(line)
    if (expectedPath !== null ? normalized === expectedPath : normalized.endsWith(suffix)) {
      return true
    }
  }
  return false
}

/** Converts in-process native registry values into the same flat map `parseWindowsRegQueryOutput` yields. */
export function windowsNativeRegistryValuesToPolicyRecord(
  values: Record<string, WindowsNativeRegistryValue | undefined>
): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [name, entry] of Object.entries(values)) {
    if (!entry) {
      continue
    }
    const { type, value } = entry
    if (type === WINDOWS_REG_DWORD && typeof value === 'number') {
      result[name] = value
    } else if (
      type === WINDOWS_REG_MULTI_SZ &&
      Array.isArray(value) &&
      value.every((item): item is string => typeof item === 'string')
    ) {
      result[name] = value.map((item) => item.trim()).filter((item) => item.length > 0)
    } else if (
      (type === WINDOWS_REG_SZ || type === WINDOWS_REG_EXPAND_SZ) &&
      typeof value === 'string'
    ) {
      result[name] = value.trim()
    } else {
      // Preserve unsupported types so policy validation fails closed instead of dropping keys.
      result[name] = { unsupportedRegType: type }
    }
  }
  return result
}

/** Parses `reg.exe query` stdout into a flat key-value map for managed policy validation. */
export function parseWindowsRegQueryOutput(stdout: string): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('HKEY_') || line.startsWith('HKLM\\')) {
      continue
    }
    const match = /^(\S+)\s+(REG_[A-Z0-9_]+)(?:\s+(.*))?$/.exec(line)
    if (!match) {
      continue
    }
    const [, name, type, rawValue = ''] = match
    const value = rawValue.trim()
    if (type === 'REG_DWORD') {
      const parsed =
        value.startsWith('0x') || value.startsWith('0X')
          ? Number.parseInt(value, 16)
          : Number.parseInt(value, 10)
      result[name] = Number.isNaN(parsed) ? value : parsed
    } else if (type === 'REG_MULTI_SZ') {
      // reg.exe prints REG_MULTI_SZ items separated by literal "\0".
      result[name] = value
        .split('\\0')
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
    } else if (type === 'REG_SZ' || type === 'REG_EXPAND_SZ') {
      result[name] = value
    } else {
      // Preserve unsupported types so policy validation fails closed instead of dropping keys.
      result[name] = { unsupportedRegType: type }
    }
  }
  return result
}
