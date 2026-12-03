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
    for (const definition of definitions as HookDefinition[]) {
      if (!hookDefinitionHasManagedCommand(definition, isManagedCommand)) {
        continue
      }
      const commands = [
        definition.command,
        definition.bash,
        definition.powershell,
        ...(Array.isArray(definition.hooks) ? definition.hooks.map((hook) => hook.command) : [])
      ]
      if (
        commands.some(
          (command) =>
            command !== undefined && isManagedCommand(command) && !currentCommands.has(command)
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
  return (
    (typeof definition.command === 'string' && isManagedCommand(definition.command)) ||
    (typeof definition.bash === 'string' && isManagedCommand(definition.bash)) ||
    (typeof definition.powershell === 'string' && isManagedCommand(definition.powershell))
  )
}

function isHookCommandLike(
  value: unknown
): value is Record<string, unknown> & { command: string; args?: string[] } {
  if (!isPlainObject(value) || typeof value.command !== 'string') {
    return false
  }
  return (
    value.args === undefined ||
    (Array.isArray(value.args) && value.args.every((arg) => typeof arg === 'string'))
  )
}

function readCaseInsensitiveTimeout(record: Record<string, unknown>): unknown {
  if (Object.hasOwn(record, 'timeout')) {
    return record.timeout
  }
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === 'timeout') {
      return value
    }
  }
  return undefined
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
    const directTimeout = readCaseInsensitiveTimeout(definition)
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
      const nestedTimeout = isPlainObject(hook) ? readCaseInsensitiveTimeout(hook) : undefined
      if (
        isHookCommandLike(hook) &&
        hookDefinitionHasManagedCommand(
          { hooks: [{ ...hook, type: 'command' }] },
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
    const cleaned = removeManagedCommands(definitions as HookDefinition[], isManagedCommand)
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
