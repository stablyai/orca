import {
  buildManagedCommandHook,
  MANAGED_HOOK_TIMEOUT_SECONDS,
  type HookDefinition,
  type HooksConfig
} from '../agent-hooks/installation/configuration/hook-config-schema'
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'
import {
  createManagedCommandMatcher,
  type ManagedCommandPredicate
} from '../agent-hooks/installation/commands/managed-hook-command-matching'
import {
  ANTIGRAVITY_EVENTS,
  ANTIGRAVITY_HOOK_BUNDLE_NAME,
  ANTIGRAVITY_MANAGED_SCRIPT_FILE_NAMES,
  type AntigravityEvent
} from './hook-events'
import {
  activeEntryField,
  indexRawAntigravityBundleFields,
  isManagedNestedHook,
  preserveRecordKeyOrder,
  resolveManagedHookTimeout,
  type RawBundleFieldIndex,
  type RawEntryActiveFields
} from './hook-timeout-policy'

export {
  getAntigravityDefaultTimeoutSeconds,
  indexRawAntigravityBundleFields,
  isValidAntigravityHookTimeoutSeconds,
  MAX_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS,
  resolveAntigravityManagedTimeoutSeconds,
  WINDOWS_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS
} from './hook-timeout-policy'

export function getBundle(config: HooksConfig): Record<string, unknown> {
  const existing = config[ANTIGRAVITY_HOOK_BUNDLE_NAME]
  return isPlainObject(existing) ? { ...existing } : {}
}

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
    if (directCommand?.key === 'command' && directCommand.value === command) {
      return true
    }
    if (!Array.isArray(definition.hooks)) {
      return false
    }
    return definition.hooks.some((hook, hookIndex) => {
      if (!isPlainObject(hook)) {
        return false
      }
      const rawHook = rawEntry?.hooks.get(hookIndex)
      const nestedCommand = activeEntryField(hook, rawHook?.command, 'command')
      const nestedArgs = activeEntryField(hook, rawHook?.args, 'args')?.value
      return (
        nestedCommand?.key === 'command' &&
        nestedCommand.value === command &&
        (nestedArgs === undefined || (Array.isArray(nestedArgs) && nestedArgs.length === 0))
      )
    })
  })
}

export function createAntigravityManagedCommandMatcher(): (command: string | undefined) => boolean {
  const matchers = ANTIGRAVITY_MANAGED_SCRIPT_FILE_NAMES.map((scriptFileName) =>
    createManagedCommandMatcher(scriptFileName)
  )
  return (command) => matchers.some((matcher) => matcher(command))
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
      if (
        directCommand &&
        typeof directCommand.value === 'string' &&
        isManagedCommand(directCommand.value) &&
        (directCommand.key !== 'command' || !currentCommands.has(directCommand.value))
      ) {
        return true
      }
      for (const altKey of ['bash', 'powershell'] as const) {
        const alt = definition[altKey]
        if (typeof alt === 'string' && isManagedCommand(alt) && !currentCommands.has(alt)) {
          return true
        }
      }
      if (!Array.isArray(definition.hooks)) {
        continue
      }
      for (let hookIndex = 0; hookIndex < definition.hooks.length; hookIndex++) {
        const hook = definition.hooks[hookIndex]
        if (!isPlainObject(hook)) {
          continue
        }
        const rawHook = rawEntry?.hooks.get(hookIndex)
        const nestedCommand = activeEntryField(hook, rawHook?.command, 'command')
        const nestedArgs = activeEntryField(hook, rawHook?.args, 'args')
        if (!isManagedNestedHook(hook, nestedCommand, nestedArgs, isManagedCommand)) {
          continue
        }
        const hasArgs = Array.isArray(nestedArgs?.value) && nestedArgs.value.length > 0
        if (
          nestedCommand.key !== 'command' ||
          hasArgs ||
          !currentCommands.has(nestedCommand.value)
        ) {
          return true
        }
      }
    }
  }
  return false
}

function cleanEventDefinitions(
  definitions: readonly unknown[],
  rawEvent: Map<number, RawEntryActiveFields> | undefined,
  isManagedCommand: ManagedCommandPredicate
): { cleaned: HookDefinition[]; removed: boolean } {
  const cleaned: HookDefinition[] = []
  let removed = false
  for (let defIndex = 0; defIndex < definitions.length; defIndex++) {
    const definition = definitions[defIndex]
    if (!isPlainObject(definition)) {
      // Preserve non-object entries verbatim.
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hooks.json is user-editable and may contain non-object array entries.
      cleaned.push(definition as HookDefinition)
      continue
    }
    const rawEntry = rawEvent?.get(defIndex)
    const directCommand = activeEntryField(definition, rawEntry?.command, 'command')
    const directCommandManaged =
      typeof directCommand?.value === 'string' && isManagedCommand(directCommand.value)

    let nextHooks: unknown[] | undefined
    let nestedRemoved = false
    if (Array.isArray(definition.hooks)) {
      nextHooks = []
      for (let hookIndex = 0; hookIndex < definition.hooks.length; hookIndex++) {
        const hook = definition.hooks[hookIndex]
        if (!isPlainObject(hook)) {
          nextHooks.push(hook)
          continue
        }
        const rawHook = rawEntry?.hooks.get(hookIndex)
        const nestedCommand = activeEntryField(hook, rawHook?.command, 'command')
        const nestedArgs = activeEntryField(hook, rawHook?.args, 'args')
        if (isManagedNestedHook(hook, nestedCommand, nestedArgs, isManagedCommand)) {
          nestedRemoved = true
          continue
        }
        nextHooks.push(
          preserveRecordKeyOrder(hook, {
            command: nestedCommand,
            timeout: rawHook?.timeout,
            args: nestedArgs
          })
        )
      }
    }

    const base = directCommandManaged
      ? Object.fromEntries(
          Object.entries(definition).filter(([key]) => key.toLowerCase() !== 'command')
        )
      : preserveRecordKeyOrder(definition, { command: directCommand, timeout: rawEntry?.timeout })
    const nextDefinition: Record<string, unknown> = { ...base }
    let altRemoved = false
    for (const altKey of ['bash', 'powershell'] as const) {
      if (typeof nextDefinition[altKey] === 'string' && isManagedCommand(nextDefinition[altKey])) {
        delete nextDefinition[altKey]
        altRemoved = true
      }
    }
    if (nextHooks !== undefined) {
      if (nextHooks.length > 0 || !nestedRemoved) {
        nextDefinition.hooks = nextHooks
      } else {
        delete nextDefinition.hooks
      }
    }

    const entryRemoved = directCommandManaged || altRemoved || nestedRemoved
    if (!entryRemoved) {
      cleaned.push(nextDefinition)
      continue
    }
    removed = true
    const hasRemainingCommand =
      typeof activeEntryField(nextDefinition, undefined, 'command')?.value === 'string' ||
      typeof nextDefinition.bash === 'string' ||
      typeof nextDefinition.powershell === 'string' ||
      (Array.isArray(nextDefinition.hooks) && nextDefinition.hooks.length > 0)
    if (hasRemainingCommand) {
      cleaned.push(nextDefinition)
    }
  }
  return { cleaned, removed }
}

function buildEventDefinition(
  event: AntigravityEvent,
  command: string,
  timeout: number
): HookDefinition {
  return event.schema === 'tool'
    ? { matcher: '*', hooks: [buildManagedCommandHook(command, timeout)] }
    : { type: 'command', command, timeout }
}

function removeManagedCommandsFromBundle(
  bundle: Record<string, unknown>,
  isManagedCommand: ManagedCommandPredicate,
  rawIndex?: RawBundleFieldIndex
): { bundle: Record<string, unknown>; removed: boolean } {
  const next = { ...bundle }
  let removed = false
  for (const [eventName, definitions] of Object.entries(next)) {
    if (!Array.isArray(definitions)) {
      continue
    }
    const result = cleanEventDefinitions(definitions, rawIndex?.get(eventName), isManagedCommand)
    removed ||= result.removed
    if (result.cleaned.length === 0) {
      delete next[eventName]
    } else {
      next[eventName] = result.cleaned
    }
  }
  return { bundle: next, removed }
}

export function buildInstalledConfig(
  config: HooksConfig,
  commandForEvent: (event: AntigravityEvent) => string,
  isManagedCommand: ManagedCommandPredicate,
  defaultTimeoutSeconds = MANAGED_HOOK_TIMEOUT_SECONDS,
  raw?: string | null
): void {
  const existingBundle = getBundle(config)
  const rawIndex = indexRawAntigravityBundleFields(raw)
  const { bundle } = removeManagedCommandsFromBundle(existingBundle, isManagedCommand, rawIndex)

  for (const event of ANTIGRAVITY_EVENTS) {
    const previous = existingBundle[event.eventName]
    const timeout = Array.isArray(previous)
      ? resolveManagedHookTimeout(
          previous,
          rawIndex?.get(event.eventName),
          isManagedCommand,
          defaultTimeoutSeconds
        )
      : defaultTimeoutSeconds
    const current = Array.isArray(bundle[event.eventName])
      ? (bundle[event.eventName] as HookDefinition[])
      : []
    bundle[event.eventName] = [
      ...current,
      buildEventDefinition(event, commandForEvent(event), timeout)
    ]
  }
  config[ANTIGRAVITY_HOOK_BUNDLE_NAME] = bundle
}

export function removeInstalledConfig(config: HooksConfig, raw?: string | null): boolean {
  const { bundle, removed } = removeManagedCommandsFromBundle(
    getBundle(config),
    createAntigravityManagedCommandMatcher(),
    indexRawAntigravityBundleFields(raw)
  )
  if (!removed) {
    return false
  }
  if (Object.keys(bundle).length === 0) {
    delete config[ANTIGRAVITY_HOOK_BUNDLE_NAME]
  } else {
    config[ANTIGRAVITY_HOOK_BUNDLE_NAME] = bundle
  }
  return true
}
