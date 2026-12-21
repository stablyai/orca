import type { ManagedHookEnvPair } from './managed-hook-reply'
import { ANTIGRAVITY_EVENTS } from '../../../antigravity/hook-events'
import { COPILOT_EVENTS } from '../../../copilot/copilot-managed-hook-definitions'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from './windows-native-hook-executable'
import { unquoteSinglePosixToken } from './posix-condition-clauses'
import { isManagedPosixWrapperCommand } from './posix-hook-command-ownership'
import { parseWindowsGuardedCmdHookCommandDetails } from './windows-guarded-cmd-hook-command'
import {
  isManagedPowerShellEncodedCommand,
  isManagedPowerShellScript,
  type PowerShellOwnershipDeps
} from './windows-powershell-hook-launcher'
import { HOOK_PARENT_CAPTURE } from '../scripts/hook-process-capture'

const ANTIGRAVITY_EVENT_NAMES: ReadonlySet<string> = new Set(
  ANTIGRAVITY_EVENTS.map((event) => event.eventName)
)
const SHELL_METACHAR_PATTERN = /[;&|<>\r\n`]|(?:\$\()/
const DIRECT_POSIX_SHELL_PREFIX = /^(?:\/bin\/sh|sh|bash)[ \t]+/
const SIMPLE_ENV_ASSIGNMENT =
  /^([A-Za-z_][A-Za-z0-9_]*)=('[^']*'(?:\\''[^']*')*|"[^"\r\n`$]*"|[^\s;&|<>\r\n`"'$]+)[ \t]+/

const COPILOT_EVENT_SET: ReadonlySet<string> = new Set(COPILOT_EVENTS)
const WINDOWS_CMD_CODEX_LAUNCHER =
  /^(?:[^\s;&|<>\r\n"']*[\\/])?cmd(?:\.exe)?\s+--%\s+\/d\s+\/v:off\s+\/c\s+@"([^"\r\n]+)"$/i
const WINDOWS_CMD_DIRECT_LAUNCHER =
  /^(?:[^\s;&|<>\r\n"']*[\\/])?cmd(?:\.exe)?\s+\/d\s+\/c\s+([^\s;&|<>\r\n"']+)(?:\s+([A-Za-z0-9_.-]+))?$/i

export const NATIVE_EXE_SUFFIX = new RegExp(
  `(?:^|/)agent-hooks/${escapeRegExp(WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME)}$`
)
const STRICT_ORCA_NATIVE_EXE = new RegExp(
  `^(?:[A-Za-z]:\\/+|\\/+)(?:[^/\\r\\n]+\\/+)*\\.orca\\/agent-hooks\\/${escapeRegExp(WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME)}$`,
  'i'
)

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const isAllowedBatchArg = (agent: string, arg: string | undefined): boolean =>
  arg === undefined || (agent === 'copilot' && COPILOT_EVENT_SET.has(arg))

export function isManagedScriptPathValue(
  pathValue: string,
  scriptNames: ReadonlySet<string>
): boolean {
  const normalized = pathValue.replaceAll('\\', '/')
  const match = normalized.match(/(?:^|\/)agent-hooks\/([^/]+)$/)
  return match !== null && scriptNames.has(match[1])
}

function isManagedScriptPath(rawPath: string, scriptNames: ReadonlySet<string>): boolean {
  const unquoted = unquoteSinglePosixToken(rawPath)
  return unquoted !== null && isManagedScriptPathValue(unquoted, scriptNames)
}

function isAllowedManagedHookEnv(
  key: string,
  value: string,
  scriptNames: ReadonlySet<string>,
  agentName: string,
  options: { runtimeHome?: boolean; allowHistorical?: boolean } = {}
): boolean {
  if (options.runtimeHome) {
    return false
  }
  if (agentName === 'cursor') {
    return (
      key === 'ORCA_CURSOR_HOOK_RESPONSE' &&
      (value === '{}' ||
        value === '{"continue":true}' ||
        (options.allowHistorical === true && value === '{"permission":"allow"}'))
    )
  }
  if (agentName === 'copilot') {
    return key === 'ORCA_COPILOT_HOOK_EVENT' && COPILOT_EVENT_SET.has(value)
  }
  if (agentName === 'antigravity' && scriptNames.has('antigravity-hook.sh')) {
    return key === 'ORCA_ANTIGRAVITY_EVENT' && ANTIGRAVITY_EVENT_NAMES.has(value)
  }
  return false
}

function parseManagedDirectShellCommand(
  command: string,
  ctx: PowerShellOwnershipDeps,
  options?: { runtimeHome?: boolean; exactRawPath?: string; allowHistorical?: boolean }
): { env: ManagedHookEnvPair | null } | null {
  let rest = command.trim()
  if (rest.startsWith(HOOK_PARENT_CAPTURE)) {
    rest = rest.slice(HOOK_PARENT_CAPTURE.length).trimStart()
  }
  let env: ManagedHookEnvPair | null = null
  const envMatch = rest.match(SIMPLE_ENV_ASSIGNMENT)
  if (envMatch) {
    const unquoted = unquoteSinglePosixToken(envMatch[2])
    if (unquoted === null || !ctx.isAllowedEnv(envMatch[1], unquoted, options)) {
      return null
    }
    env = [envMatch[1], unquoted]
    rest = rest.slice(envMatch[0].length)
    if (SIMPLE_ENV_ASSIGNMENT.test(rest)) {
      return null
    }
  }
  if (rest.endsWith(' || :')) {
    rest = rest.slice(0, -' || :'.length).trimEnd()
  }
  const withoutShell = rest.replace(DIRECT_POSIX_SHELL_PREFIX, '')
  const matches =
    options?.exactRawPath !== undefined
      ? withoutShell === options.exactRawPath
      : isManagedScriptPath(withoutShell, ctx.scriptNames)
  return matches ? { env } : null
}

function isManagedNativeExecutableCommand(command: string, agentName: string): boolean {
  const trimmed = command.trim()
  if (!trimmed || SHELL_METACHAR_PATTERN.test(trimmed)) {
    return false
  }
  let exeToken: string
  let rest: string
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quote = trimmed[0]
    const closeIdx = trimmed.indexOf(quote, 1)
    if (closeIdx === -1) {
      return false
    }
    exeToken = trimmed.slice(1, closeIdx)
    rest = trimmed.slice(closeIdx + 1)
  } else {
    const splitIdx = trimmed.search(/\s/)
    if (splitIdx === -1) {
      return false
    }
    exeToken = trimmed.slice(0, splitIdx)
    rest = trimmed.slice(splitIdx)
  }
  if (!NATIVE_EXE_SUFFIX.test(exeToken.replaceAll('\\', '/'))) {
    return false
  }
  const args = rest.trim().split(/\s+/).filter(Boolean)
  if (args.length === 0 || args[0] !== agentName) {
    return false
  }
  return args.length === 1 || (args.length === 2 && /^[A-Za-z0-9_.-]+$/.test(args[1]))
}

function isManagedWindowsCmdCommand(
  command: string,
  scriptNames: ReadonlySet<string>,
  agentName: string
): boolean {
  const trimmed = command.trim()
  const guarded = parseWindowsGuardedCmdHookCommandDetails(trimmed)
  if (guarded !== null) {
    if (STRICT_ORCA_NATIVE_EXE.test(guarded.scriptPath.replaceAll('\\', '/'))) {
      return guarded.args.length === 1 && guarded.args[0] === agentName
    }
    return (
      isManagedScriptPathValue(guarded.scriptPath, scriptNames) &&
      guarded.args.length <= 1 &&
      isAllowedBatchArg(agentName, guarded.args[0])
    )
  }
  const codexMatch = trimmed.match(WINDOWS_CMD_CODEX_LAUNCHER)
  if (codexMatch) {
    return isManagedScriptPathValue(codexMatch[1], scriptNames)
  }
  const directMatch = trimmed.match(WINDOWS_CMD_DIRECT_LAUNCHER)
  return (
    directMatch !== null &&
    isManagedScriptPathValue(directMatch[1], scriptNames) &&
    isAllowedBatchArg(agentName, directMatch[2])
  )
}

/** True only when Orca owns the entire command string, never for composite user commands. */
export function isOwnedManagedHookCommand(
  command: string,
  scriptNames: ReadonlySet<string>,
  agentName: string
): boolean {
  const deps: PowerShellOwnershipDeps = {
    scriptNames,
    agentName,
    nativeExeSuffix: NATIVE_EXE_SUFFIX,
    isManagedScriptPathValue,
    isAllowedBatchArg,
    isAllowedEnv: (key, value, options) =>
      isAllowedManagedHookEnv(key, value, scriptNames, agentName, options)
  }
  return (
    parseManagedDirectShellCommand(command, deps) !== null ||
    isManagedNativeExecutableCommand(command, agentName) ||
    isManagedWindowsCmdCommand(command, scriptNames, agentName) ||
    isManagedPowerShellEncodedCommand(command, deps) ||
    // `shell: 'powershell'` entries carry the script unencoded.
    isManagedPowerShellScript(command, deps) ||
    isManagedPosixWrapperCommand(command, deps, {
      isManagedScriptPath,
      parseDirectShell: parseManagedDirectShellCommand
    })
  )
}
