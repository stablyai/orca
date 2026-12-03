import {
  buildManagedCommandHook,
  MANAGED_HOOK_TIMEOUT_SECONDS,
  type HookDefinition,
  type HooksConfig
} from '../agent-hooks/installation/configuration/hook-config-schema'
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'
import {
  createManagedCommandMatcher,
  hookDefinitionHasManagedCommand,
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
  isValidAntigravityHookTimeoutSeconds,
  readCaseInsensitiveProperty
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
      definition.command === command ||
      (Array.isArray(definition.hooks) && definition.hooks.some((hook) => hook.command === command))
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
  isManagedCommand: (command: string | undefined) => boolean,
  currentCommands: ReadonlySet<string>
): boolean {
  for (const definitions of Object.values(bundle)) {
    if (!Array.isArray(definitions)) {
      continue
    }
    for (const definition of definitions) {
      if (!isPlainObject(definition)) {
        continue
      }
      const directCommand = readCaseInsensitiveProperty(definition, 'command')
      const directKeyNonCanonical =
        typeof directCommand === 'string' &&
        isManagedCommand(directCommand) &&
        !Object.hasOwn(definition, 'command')
      if (directKeyNonCanonical) {
        return true
      }
      const directCommands = [directCommand, definition.bash, definition.powershell]
      const nestedCommands = Array.isArray(definition.hooks)
        ? definition.hooks.flatMap((hook) => {
            if (!isPlainObject(hook)) {
              return []
            }
            const cmd = readCaseInsensitiveProperty(hook, 'command')
            return typeof cmd === 'string' ? [cmd] : []
          })
        : []
      const nestedNonCanonical =
        Array.isArray(definition.hooks) &&
        definition.hooks.some((hook) => {
          if (!isPlainObject(hook)) {
            return false
          }
          const cmd = readCaseInsensitiveProperty(hook, 'command')
          return typeof cmd === 'string' && isManagedCommand(cmd) && !Object.hasOwn(hook, 'command')
        })
      if (nestedNonCanonical) {
        return true
      }
      if (
        [...directCommands, ...nestedCommands].some(
          (command) =>
            typeof command === 'string' &&
            isManagedCommand(command) &&
            !currentCommands.has(command)
        )
      ) {
        return true
      }
    }
  }
  return false
}

function isManagedDirectCommand(
  definition: Record<string, unknown>,
  isManagedCommand: ManagedCommandPredicate
): boolean {
  const command = readCaseInsensitiveProperty(definition, 'command')
  return (
    (typeof command === 'string' && isManagedCommand(command)) ||
    (typeof definition.bash === 'string' && isManagedCommand(definition.bash)) ||
    (typeof definition.powershell === 'string' && isManagedCommand(definition.powershell))
  )
}

function normalizeManagedCommandKey(
  record: Record<string, unknown>,
  isManagedCommand: ManagedCommandPredicate,
  checkNestedArgs: boolean
): Record<string, unknown> {
  if (Object.hasOwn(record, 'command')) {
    return record
  }
  const command = readCaseInsensitiveProperty(record, 'command')
  if (typeof command !== 'string') {
    return record
  }
  const args = Array.isArray(record.args)
    ? record.args.filter((arg): arg is string => typeof arg === 'string')
    : undefined
  const matches = checkNestedArgs
    ? hookDefinitionHasManagedCommand(
        { hooks: [{ ...record, type: 'command', command, ...(args ? { args } : {}) }] },
        isManagedCommand
      )
    : isManagedCommand(command)
  if (!matches) {
    return record
  }
  const normalized: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() !== 'command') {
      normalized[key] = value
    }
  }
  normalized.command = command
  return normalized
}

function normalizeManagedCommandKeysInDefinitions(
  definitions: HookDefinition[],
  isManagedCommand: ManagedCommandPredicate
): HookDefinition[] {
  return definitions.map((definition) => {
    if (!isPlainObject(definition)) {
      return definition
    }
    const normalizedDirect = normalizeManagedCommandKey(definition, isManagedCommand, false)
    if (!Array.isArray(normalizedDirect.hooks)) {
      return normalizedDirect
    }
    const hooks = normalizedDirect.hooks.map((hook) =>
      isPlainObject(hook) ? normalizeManagedCommandKey(hook, isManagedCommand, true) : hook
    )
    return { ...normalizedDirect, hooks }
  })
}

function resolveManagedHookTimeout(
  definitions: readonly unknown[],
  isManagedCommand: ManagedCommandPredicate,
  defaultTimeoutSeconds: number
): number {
  const validTimeouts: number[] = []
  for (const definition of definitions) {
    if (!isPlainObject(definition)) {
      continue
    }
    const directTimeout = readCaseInsensitiveProperty(definition, 'timeout')
    if (
      isManagedDirectCommand(definition, isManagedCommand) &&
      isValidAntigravityHookTimeoutSeconds(directTimeout)
    ) {
      validTimeouts.push(directTimeout)
    }
    if (!Array.isArray(definition.hooks)) {
      continue
    }
    for (const hook of definition.hooks) {
      if (!isPlainObject(hook)) {
        continue
      }
      const command = readCaseInsensitiveProperty(hook, 'command')
      const args = hook.args
      const validArgs =
        args === undefined || (Array.isArray(args) && args.every((arg) => typeof arg === 'string'))
      const nestedTimeout = readCaseInsensitiveProperty(hook, 'timeout')
      if (
        typeof command === 'string' &&
        validArgs &&
        hookDefinitionHasManagedCommand(
          { hooks: [{ ...hook, type: 'command', command, ...(args ? { args } : {}) }] },
          isManagedCommand
        ) &&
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

function buildEventDefinition(
  event: AntigravityEvent,
  command: string,
  timeout: number
): HookDefinition {
  if (event.schema === 'tool') {
    return {
      matcher: '*',
      hooks: [buildManagedCommandHook(command, timeout)]
    }
  }
  return { type: 'command', command, timeout }
}

function removeManagedCommandsFromBundle(
  bundle: Record<string, unknown>,
  isManagedCommand: ManagedCommandPredicate
): Record<string, unknown> {
  const next = { ...bundle }
  for (const [eventName, definitions] of Object.entries(next)) {
    if (!Array.isArray(definitions)) {
      continue
    }
    const normalized = normalizeManagedCommandKeysInDefinitions(
      definitions as HookDefinition[],
      isManagedCommand
    )
    const cleaned = removeManagedCommands(normalized, isManagedCommand)
    if (cleaned.length === 0) {
      delete next[eventName]
    } else {
      next[eventName] = cleaned
    }
  }
  return next
}

export function buildInstalledConfig(
  config: HooksConfig,
  commandForEvent: (event: AntigravityEvent) => string,
  isManagedCommand: ManagedCommandPredicate,
  defaultTimeoutSeconds = MANAGED_HOOK_TIMEOUT_SECONDS
): void {
  const existingBundle = getBundle(config)
  const bundle = removeManagedCommandsFromBundle(existingBundle, isManagedCommand)

  for (const event of ANTIGRAVITY_EVENTS) {
    const previous = existingBundle[event.eventName]
    const timeout = Array.isArray(previous)
      ? resolveManagedHookTimeout(previous, isManagedCommand, defaultTimeoutSeconds)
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

export function removeInstalledConfig(config: HooksConfig): void {
  const isManagedCommand = createAntigravityManagedCommandMatcher()
  const bundle = removeManagedCommandsFromBundle(getBundle(config), isManagedCommand)
  if (Object.keys(bundle).length === 0) {
    delete config[ANTIGRAVITY_HOOK_BUNDLE_NAME]
    return
  }
  config[ANTIGRAVITY_HOOK_BUNDLE_NAME] = bundle
}
