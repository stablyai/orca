import { MANAGED_HOOK_TIMEOUT_SECONDS } from '../agent-hooks/installation/configuration/hook-config-schema'
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'
import type { ManagedCommandPredicate } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import {
  activeEntryField,
  activeHooksArray,
  isManagedCommandEntry,
  type RawEntryActiveFields
} from './hook-raw-json-fields'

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

export function resolveManagedHookTimeout(
  definitions: readonly unknown[],
  rawEvent: Map<number, RawEntryActiveFields> | undefined,
  isManagedCommand: ManagedCommandPredicate,
  defaultTimeoutSeconds: number
): number {
  const validTimeouts: number[] = []
  for (let defIndex = 0; defIndex < definitions.length; defIndex++) {
    const definition = definitions[defIndex]
    if (!isPlainObject(definition)) {
      continue
    }
    const rawEntry = rawEvent?.get(defIndex)
    const direct = activeEntryField(definition, rawEntry?.command, 'command')
    const directArgs = activeEntryField(definition, rawEntry?.args, 'args')
    const directManaged =
      isManagedCommandEntry(definition, direct, directArgs, isManagedCommand) ||
      (typeof definition.bash === 'string' && isManagedCommand(definition.bash)) ||
      (typeof definition.powershell === 'string' && isManagedCommand(definition.powershell))
    const directTimeout = activeEntryField(definition, rawEntry?.timeout, 'timeout')?.value
    if (directManaged && isValidAntigravityHookTimeoutSeconds(directTimeout)) {
      validTimeouts.push(directTimeout)
    }
    const activeHooks = activeHooksArray(definition, rawEntry)
    if (!activeHooks) {
      continue
    }
    for (let hookIndex = 0; hookIndex < activeHooks.hooks.length; hookIndex++) {
      const hook = activeHooks.hooks[hookIndex]
      if (!isPlainObject(hook)) {
        continue
      }
      const rawHook = rawEntry?.hooks.get(hookIndex)
      const nestedCommand = activeEntryField(hook, rawHook?.command, 'command')
      const nestedArgs = activeEntryField(hook, rawHook?.args, 'args')
      const nestedTimeout = activeEntryField(hook, rawHook?.timeout, 'timeout')?.value
      if (
        isManagedCommandEntry(hook, nestedCommand, nestedArgs, isManagedCommand) &&
        isValidAntigravityHookTimeoutSeconds(nestedTimeout)
      ) {
        validTimeouts.push(nestedTimeout)
      }
    }
  }
  const nonLegacy =
    defaultTimeoutSeconds > MANAGED_HOOK_TIMEOUT_SECONDS
      ? validTimeouts.filter((value) => value !== MANAGED_HOOK_TIMEOUT_SECONDS)
      : validTimeouts
  const custom = nonLegacy.filter((value) => value !== defaultTimeoutSeconds)
  return custom.length > 0 ? Math.max(...custom) : defaultTimeoutSeconds
}
