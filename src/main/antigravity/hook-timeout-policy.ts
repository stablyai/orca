import { MANAGED_HOOK_TIMEOUT_SECONDS } from '../agent-hooks/installation/configuration/hook-config-schema'

// Matches agy's own 30 s default; Windows AV/EDR and PowerShell startup under load routinely pass 10 s (#55439).
export const WINDOWS_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS = 30
// agy's hooks.json schema rejects timeout values above signed 32-bit int max.
export const MAX_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS = 2_147_483_647

export function getAntigravityDefaultTimeoutSeconds(
  platform: NodeJS.Platform = process.platform
): number {
  return platform === 'win32'
    ? WINDOWS_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS
    : MANAGED_HOOK_TIMEOUT_SECONDS
}

export function isValidAntigravityHookTimeoutSeconds(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS
  )
}

export function resolveAntigravityManagedTimeoutSeconds(
  existing: unknown,
  defaultTimeoutSeconds: number
): number {
  if (!isValidAntigravityHookTimeoutSeconds(existing)) {
    return defaultTimeoutSeconds
  }
  if (
    defaultTimeoutSeconds > MANAGED_HOOK_TIMEOUT_SECONDS &&
    existing === MANAGED_HOOK_TIMEOUT_SECONDS
  ) {
    return defaultTimeoutSeconds
  }
  return existing
}

/** Matches Go encoding/json field resolution: exact lowercase key wins, otherwise last case-insensitive key. */
export function readCaseInsensitiveProperty(
  record: Record<string, unknown>,
  targetLowerKey: string
): unknown {
  if (Object.hasOwn(record, targetLowerKey)) {
    return record[targetLowerKey]
  }
  let matched: unknown
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === targetLowerKey) {
      matched = value
    }
  }
  return matched
}
