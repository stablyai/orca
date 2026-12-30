import {
  getWindowsNativeHookAgent,
  WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME
} from './windows-native-hook-executable'
import { parseWindowsNativeHookGuard } from './windows-native-hook-guard-command'
import {
  isManagedScriptPathValue,
  isOwnedManagedHookCommand
} from './managed-hook-command-ownership'
import type { HookCommandConfig, HookDefinition } from '../configuration/hook-config-schema'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

const STRICT_ORCA_NATIVE_EXE = new RegExp(
  `^(?:[A-Za-z]:\\/+|\\/+)(?:[^/\\r\\n]+\\/+)*\\.orca\\/agent-hooks\\/${WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME.replaceAll('.', '\\.')}$`,
  'i'
)

const POSIX_SIMPLE_SHELL_EXECUTABLE = /^(?:\/bin\/sh|sh|bash|cmd|cmd\.exe)$/i
const CMD_EXECUTABLE = /^cmd(?:\.exe)?$/i
const POWERSHELL_EXECUTABLE = /(?:^|\/)(?:powershell(?:\.exe)?|pwsh(?:\.exe)?)$/i

/** `execForm` matches an exec-form native exe entry's argv, which must not be re-split. */
export type ManagedCommandPredicate = ((command: string | undefined) => boolean) & {
  readonly execForm?: (nativeExecutableArgs: readonly string[]) => boolean
}

// Match only commands whose ownership by Orca is established, so user-maintained or composite
// commands that merely reference an Orca hook are never removed.
export function createManagedCommandMatcher(scriptFileName: string): ManagedCommandPredicate {
  const scriptStem = scriptFileName.replace(/\.(?:cmd|ps1|sh)$/, '')
  // Sweep every platform suffix after a platform switch.
  const scriptNames = new Set([
    scriptFileName,
    `${scriptStem}.cmd`,
    `${scriptStem}.ps1`,
    `${scriptStem}.sh`
  ])
  const agentName = getWindowsNativeHookAgent(scriptFileName)
  // hooks.json is user-editable, so a command may not be a string.
  const matches = (command: unknown): boolean =>
    typeof command === 'string' &&
    command.trim().length > 0 &&
    isOwnedManagedHookCommand(command, scriptNames, agentName)
  // Kept off the call signature so point-free `.filter(matcher)` never passes an index as argv.
  const execForm = ([agent, scriptPath, ...extra]: readonly string[]): boolean =>
    agent === agentName &&
    extra.length === 0 &&
    (scriptPath === undefined || isManagedScriptPathValue(scriptPath, scriptNames))
  return Object.assign(matches, { execForm })
}

export function stripManagedHookEntries(
  hooks: Record<string, HookDefinition[] | undefined>,
  matches: ManagedCommandPredicate,
  skipEvents?: ReadonlySet<string>
): boolean {
  let changed = false
  for (const [eventName, definitions] of Object.entries(hooks)) {
    if (skipEvents?.has(eventName) || !Array.isArray(definitions)) {
      continue
    }
    const cleaned = removeManagedCommands(definitions, matches)
    if (cleaned.length !== definitions.length || cleaned.some((d, i) => d !== definitions[i])) {
      changed = true
    }
    if (cleaned.length === 0) {
      delete hooks[eventName]
    } else {
      hooks[eventName] = cleaned
    }
  }
  return changed
}

export function removeManagedCommands(
  definitions: HookDefinition[],
  isManagedCommand: ManagedCommandPredicate
): HookDefinition[] {
  return definitions.flatMap((definition) => {
    // hooks.json is user-editable, so an entry may not be an object; keep it untouched.
    if (!isPlainRecord(definition)) {
      return [definition]
    }
    const directCommandKeys = ['command', 'bash', 'powershell'] as const
    const directManagedKeys = directCommandKeys.filter((key) =>
      directDefinitionKeyIsManaged(definition, key, isManagedCommand)
    )
    const hasNestedHooks = Array.isArray(definition.hooks)
    const hasManagedNestedHook =
      hasNestedHooks &&
      definition.hooks!.some((hook) => hookHasManagedCommand(hook, isManagedCommand))

    if (directManagedKeys.length === 0 && !hasManagedNestedHook) {
      return [definition]
    }

    const removedKeys = new Set<string>(directManagedKeys)
    if (removedKeys.has('command') && Array.isArray(definition.args)) {
      removedKeys.add('args')
    }
    const filteredHooks = hasManagedNestedHook
      ? definition.hooks!.filter((hook) => !hookHasManagedCommand(hook, isManagedCommand))
      : undefined
    if (hasManagedNestedHook && filteredHooks!.length === 0) {
      removedKeys.add('hooks')
    }

    const keptEntries: [string, unknown][] = []
    for (const [key, value] of Object.entries(definition)) {
      if (removedKeys.has(key)) {
        continue
      }
      keptEntries.push([
        key,
        key === 'hooks' && filteredHooks !== undefined ? filteredHooks : value
      ])
    }
    const nextDefinition: HookDefinition = Object.fromEntries(keptEntries)

    const hasCommandAfterCleanup =
      directCommandKeys.some((key) => typeof nextDefinition[key] === 'string') ||
      (Array.isArray(nextDefinition.hooks) && nextDefinition.hooks.length > 0)
    if (!hasCommandAfterCleanup) {
      return []
    }

    return [nextDefinition]
  })
}

export function hookHasManagedCommand(hook: HookCommandConfig, matches: ManagedCommandPredicate) {
  if (!isPlainRecord(hook) || typeof hook.command !== 'string') {
    return false
  }
  if (hook.args !== undefined && !Array.isArray(hook.args)) {
    return false
  }
  const args = hook.args ?? []
  if (args.length === 0) {
    return matches(hook.command)
  }
  if (!args.every((arg): arg is string => typeof arg === 'string')) {
    return false
  }
  const guard = parseWindowsNativeHookGuard(hook.command, args)
  if (guard) {
    return (
      STRICT_ORCA_NATIVE_EXE.test(guard.exePath.replaceAll('\\', '/')) &&
      matches.execForm?.([guard.agent]) === true
    )
  }
  const normalizedCommand = hook.command.trim().replaceAll('\\', '/')
  if (POSIX_SIMPLE_SHELL_EXECUTABLE.test(normalizedCommand)) {
    if (args.length === 1) {
      return matches(args[0])
    }
    const commandFlag = CMD_EXECUTABLE.test(normalizedCommand) ? '/c' : '-c'
    if (args.length === 2 && args[0] === commandFlag) {
      return matches(args[1])
    }
    if (commandFlag === '/c' && args.length === 3 && args[0] === '/d' && args[1] === '/c') {
      return matches(args[2])
    }
    return false
  }
  const isNativeExecutable = STRICT_ORCA_NATIVE_EXE.test(normalizedCommand)
  if (isNativeExecutable && matches.execForm) {
    // A spaced exe or script path cannot survive joining and re-splitting.
    return matches.execForm(args)
  }
  if (POWERSHELL_EXECUTABLE.test(normalizedCommand)) {
    // Joining is only faithful when each configured argument is a single token.
    return args.every((arg) => /^\S+$/.test(arg)) && matches(`${hook.command} ${args.join(' ')}`)
  }
  return false
}

// Users may opt a managed hook into async; keep that choice when the hook is rewritten.
export function withPreviousManagedAsync(
  hook: HookCommandConfig,
  definitions: HookDefinition[],
  matches: ManagedCommandPredicate
): HookCommandConfig {
  const async = definitions
    .flatMap((definition) =>
      isPlainRecord(definition) && Array.isArray(definition.hooks) ? definition.hooks : []
    )
    .find(
      (prev) =>
        isPlainRecord(prev) &&
        typeof prev.async === 'boolean' &&
        hookHasManagedCommand(prev, matches)
    )?.async
  return async === undefined ? hook : { ...hook, async }
}

export function hasNonEmptySiblingArgs(record: Record<string, unknown>): boolean {
  return record.args !== undefined && !(Array.isArray(record.args) && record.args.length === 0)
}

function directDefinitionKeyIsManaged(
  definition: HookDefinition,
  key: 'command' | 'bash' | 'powershell',
  isManagedCommand: ManagedCommandPredicate
): boolean {
  const value = definition[key]
  if (typeof value !== 'string') {
    return false
  }
  // Orca never writes sibling `args` on top-level definitions; preserve any definition that carries them.
  if (hasNonEmptySiblingArgs(definition)) {
    return false
  }
  return isManagedCommand(value)
}

export function hookDefinitionHasManagedCommand(
  definition: HookDefinition,
  isManagedCommand: ManagedCommandPredicate
): boolean {
  return (
    isPlainRecord(definition) &&
    (directDefinitionKeyIsManaged(definition, 'command', isManagedCommand) ||
      directDefinitionKeyIsManaged(definition, 'bash', isManagedCommand) ||
      directDefinitionKeyIsManaged(definition, 'powershell', isManagedCommand) ||
      (Array.isArray(definition.hooks) &&
        definition.hooks.some((hook) => hookHasManagedCommand(hook, isManagedCommand))))
  )
}
