import type { HookDefinition } from '../agent-hooks/installation/configuration/hook-config-schema'
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'
import {
  hasNonEmptySiblingArgs,
  type ManagedCommandPredicate
} from '../agent-hooks/installation/commands/managed-hook-command-matching'
import {
  activeEntryField,
  activeHooksArray,
  hasNoCustomArgs,
  indexRawAntigravityBundleFields,
  isManagedCommandEntry,
  type RawEntryActiveFields
} from './hook-raw-json-fields'

export function hasManagedCommand(
  definitions: HookDefinition[],
  command: string,
  rawEvent?: Map<number, RawEntryActiveFields>
): boolean {
  return definitions.some((definition, defIndex) => {
    if (!isPlainObject(definition)) {
      return false
    }
    const rawEntry = rawEvent?.get(defIndex)
    const directCommand = activeEntryField(definition, rawEntry?.command, 'command')
    const directArgs = activeEntryField(definition, rawEntry?.args, 'args')?.value
    if (
      directCommand?.key === 'command' &&
      directCommand.value === command &&
      hasNoCustomArgs(directArgs)
    ) {
      return true
    }
    const activeHooks = activeHooksArray(definition, rawEntry)
    if (!activeHooks || activeHooks.key !== 'hooks') {
      return false
    }
    return activeHooks.hooks.some((hook, hookIndex) => {
      if (!isPlainObject(hook)) {
        return false
      }
      const rawHook = rawEntry?.hooks.get(hookIndex)
      const nestedCommand = activeEntryField(hook, rawHook?.command, 'command')
      const nestedArgs = activeEntryField(hook, rawHook?.args, 'args')?.value
      return (
        nestedCommand?.key === 'command' &&
        nestedCommand.value === command &&
        hasNoCustomArgs(nestedArgs)
      )
    })
  })
}

export function bundleHasStaleManagedCommand(
  bundle: Record<string, unknown>,
  isManagedCommand: ManagedCommandPredicate,
  currentCommands: ReadonlySet<string>,
  raw?: string | null
): boolean {
  const rawIndex = indexRawAntigravityBundleFields(raw)
  for (const [eventName, definitions] of Object.entries(bundle)) {
    if (!Array.isArray(definitions)) {
      continue
    }
    const rawEvent = rawIndex?.get(eventName)
    for (let defIndex = 0; defIndex < definitions.length; defIndex++) {
      const definition = definitions[defIndex]
      if (!isPlainObject(definition)) {
        continue
      }
      const rawEntry = rawEvent?.get(defIndex)
      const directCommand = activeEntryField(definition, rawEntry?.command, 'command')
      const directArgs = activeEntryField(definition, rawEntry?.args, 'args')
      if (
        isManagedCommandEntry(definition, directCommand, directArgs, isManagedCommand) &&
        (directCommand.key !== 'command' ||
          !hasNoCustomArgs(directArgs?.value) ||
          !currentCommands.has(directCommand.value))
      ) {
        return true
      }
      if (!hasNonEmptySiblingArgs(definition)) {
        for (const altKey of ['bash', 'powershell'] as const) {
          const alt = definition[altKey]
          if (typeof alt === 'string' && isManagedCommand(alt) && !currentCommands.has(alt)) {
            return true
          }
        }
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
        if (!isManagedCommandEntry(hook, nestedCommand, nestedArgs, isManagedCommand)) {
          continue
        }
        if (
          activeHooks.key !== 'hooks' ||
          nestedCommand.key !== 'command' ||
          !hasNoCustomArgs(nestedArgs?.value) ||
          !currentCommands.has(nestedCommand.value)
        ) {
          return true
        }
      }
    }
  }
  return false
}
