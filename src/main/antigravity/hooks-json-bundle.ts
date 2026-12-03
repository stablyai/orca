import {
  buildManagedCommandHook,
  MANAGED_HOOK_TIMEOUT_SECONDS,
  type HookDefinition,
  type HooksConfig
} from '../agent-hooks/installation/configuration/hook-config-schema'
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'
import {
  createManagedCommandMatcher,
  removeManagedCommands,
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
  preserveActiveCaseInsensitiveKeyOrder,
  resolveManagedHookTimeout,
  type ActiveCaseInsensitiveField,
  type RawBundleFieldIndex,
  type RawEntryActiveFields
} from './hook-timeout-policy'

export {
  getAntigravityDefaultTimeoutSeconds,
  isValidAntigravityHookTimeoutSeconds,
  MAX_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS,
  resolveAntigravityManagedTimeoutSeconds,
  WINDOWS_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS
} from './hook-timeout-policy'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function getBundle(config: HooksConfig): Record<string, unknown> {
  const existing = config[ANTIGRAVITY_HOOK_BUNDLE_NAME]
  return isRecord(existing) ? { ...existing } : {}
}

export function hasManagedCommand(definitions: HookDefinition[], command: string): boolean {
  return definitions.some(
    (definition) =>
      isPlainObject(definition) &&
      (definition.command === command ||
        (Array.isArray(definition.hooks) &&
          definition.hooks.some(
            (hook) =>
              isPlainObject(hook) &&
              hook.command === command &&
              (!Array.isArray(hook.args) || hook.args.length === 0)
          )))
  )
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
        const nestedCommand = activeEntryField(
          hook,
          rawEntry?.hooks.get(hookIndex)?.command,
          'command'
        )
        if (!isManagedNestedHook(hook, nestedCommand, isManagedCommand)) {
          continue
        }
        const hasArgs = Array.isArray(hook.args) && hook.args.length > 0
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

function normalizeEntryCommandKey(
  record: Record<string, unknown>,
  commandField: ActiveCaseInsensitiveField | undefined,
  timeoutField: ActiveCaseInsensitiveField | undefined,
  isManaged: boolean
): Record<string, unknown> {
  if (!isManaged) {
    const withCommandOrder = preserveActiveCaseInsensitiveKeyOrder(record, commandField, 'command')
    return preserveActiveCaseInsensitiveKeyOrder(withCommandOrder, timeoutField, 'timeout')
  }
  if (!commandField || typeof commandField.value !== 'string') {
    return record
  }
  const normalized: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() !== 'command') {
      normalized[key] = value
    }
  }
  normalized.command = commandField.value
  return normalized
}

function normalizeDefinitionsForRemoval(
  definitions: readonly unknown[],
  rawEvent: Map<number, RawEntryActiveFields> | undefined,
  isManagedCommand: ManagedCommandPredicate
): HookDefinition[] {
  const result: HookDefinition[] = []
  for (let defIndex = 0; defIndex < definitions.length; defIndex++) {
    const definition = definitions[defIndex]
    if (!isPlainObject(definition)) {
      // Preserve non-object entries verbatim so removeManagedCommands keeps them untouched.
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: removeManagedCommands handles non-object HookDefinition entries defensively.
      result.push(definition as HookDefinition)
      continue
    }
    const rawEntry = rawEvent?.get(defIndex)
    const directCommand = activeEntryField(definition, rawEntry?.command, 'command')
    const directManaged =
      directCommand !== undefined &&
      typeof directCommand.value === 'string' &&
      isManagedCommand(directCommand.value)
    const normalizedDirect = normalizeEntryCommandKey(
      definition,
      directCommand,
      rawEntry?.timeout,
      directManaged
    )
    if (!Array.isArray(normalizedDirect.hooks)) {
      result.push(normalizedDirect)
      continue
    }
    const hooks = normalizedDirect.hooks.map((hook, hookIndex) => {
      if (!isPlainObject(hook)) {
        return hook
      }
      const rawHook = rawEntry?.hooks.get(hookIndex)
      const nestedCommand = activeEntryField(hook, rawHook?.command, 'command')
      const managed = isManagedNestedHook(hook, nestedCommand, isManagedCommand)
      return normalizeEntryCommandKey(hook, nestedCommand, rawHook?.timeout, managed)
    })
    result.push({ ...normalizedDirect, hooks })
  }
  return result
}

function countHooksInDefinitions(definitions: readonly unknown[]): number {
  let count = 0
  for (const definition of definitions) {
    count += 1
    if (isPlainObject(definition) && Array.isArray(definition.hooks)) {
      count += definition.hooks.length
    }
  }
  return count
}

function buildEventDefinition(
  event: AntigravityEvent,
  command: string,
  timeout: number
): HookDefinition {
  if (event.schema === 'tool') {
    return { matcher: '*', hooks: [buildManagedCommandHook(command, timeout)] }
  }
  return { type: 'command', command, timeout }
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
    const normalized = normalizeDefinitionsForRemoval(
      definitions,
      rawIndex?.get(eventName),
      isManagedCommand
    )
    const cleaned = removeManagedCommands(normalized, isManagedCommand)
    if (countHooksInDefinitions(cleaned) !== countHooksInDefinitions(definitions)) {
      removed = true
    }
    if (cleaned.length === 0) {
      delete next[eventName]
    } else {
      next[eventName] = cleaned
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
    const cleaned = removeManagedCommands(current, isManagedCommand)
    bundle[event.eventName] = [
      ...cleaned,
      buildEventDefinition(event, commandForEvent(event), timeout)
    ]
  }

  config[ANTIGRAVITY_HOOK_BUNDLE_NAME] = bundle
}

export function removeInstalledConfig(config: HooksConfig, raw?: string | null): boolean {
  const isManagedCommand = createAntigravityManagedCommandMatcher()
  const rawIndex = indexRawAntigravityBundleFields(raw)
  const { bundle, removed } = removeManagedCommandsFromBundle(
    getBundle(config),
    isManagedCommand,
    rawIndex
  )
  if (!removed) {
    return false
  }
  if (Object.keys(bundle).length === 0) {
    delete config[ANTIGRAVITY_HOOK_BUNDLE_NAME]
    return true
  }
  config[ANTIGRAVITY_HOOK_BUNDLE_NAME] = bundle
  return true
}
