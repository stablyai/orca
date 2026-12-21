import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from './windows-native-hook-executable'
import { unquoteSinglePosixToken } from './posix-condition-clauses'
import { HOOK_PARENT_CAPTURE } from '../scripts/hook-process-capture'
import { isManagedPosixWrapperCommand } from './posix-hook-command-ownership'
import {
  isManagedPowerShellEncodedCommand,
  isManagedPowerShellScript,
  isManagedWindowsCmdCommand,
  type ManagedPathOwnershipContext
} from './windows-hook-command-ownership'

const ANTIGRAVITY_EVENT_NAMES = new Set([
  'PreInvocation',
  'PostInvocation',
  'PreToolUse',
  'PostToolUse',
  'Stop'
])
const COPILOT_EVENT_NAME = /^[A-Za-z][A-Za-z0-9_]*$/

const SHELL_METACHAR_PATTERN = /[;&|<>\r\n`]|(?:\$\()/
const DIRECT_POSIX_SHELL_PREFIX = /^(?:\/bin\/sh|sh|bash)[ \t]+/
const SIMPLE_ENV_ASSIGNMENT =
  /^([A-Za-z_][A-Za-z0-9_]*)=('[^']*'(?:\\''[^']*')*|"[^"\r\n`$]*"|[^\s;&|<>\r\n`"'$]+)[ \t]+/

export const NATIVE_EXE_SUFFIX = new RegExp(
  `(?:^|/)agent-hooks/${WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
)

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

function parseManagedDirectShellCommand(
  command: string,
  scriptNames: ReadonlySet<string>
): { env: Record<string, string>; envEntries: [string, string][] } | null {
  let rest = command.trim()
  if (rest.startsWith(HOOK_PARENT_CAPTURE)) {
    rest = rest.slice(HOOK_PARENT_CAPTURE.length).trimStart()
  }
  const env: Record<string, string> = {}
  const envEntries: [string, string][] = []
  for (;;) {
    const envMatch = rest.match(SIMPLE_ENV_ASSIGNMENT)
    if (!envMatch) {
      break
    }
    const unquoted = unquoteSinglePosixToken(envMatch[2])
    if (unquoted === null) {
      return null
    }
    env[envMatch[1]] = unquoted
    envEntries.push([envMatch[1], unquoted])
    rest = rest.slice(envMatch[0].length)
  }
  if (rest.endsWith(' || :')) {
    rest = rest.slice(0, -' || :'.length).trimEnd()
  }
  const withoutShell = rest.replace(DIRECT_POSIX_SHELL_PREFIX, '')
  return isManagedScriptPath(withoutShell, scriptNames) ? { env, envEntries } : null
}

function isManagedNativeExecutableCommand(command: string, agentName: string): boolean {
  const trimmed = command.trim()
  if (!trimmed || SHELL_METACHAR_PATTERN.test(trimmed)) {
    return false
  }
  let exeToken: string
  let rest: string
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const closeIdx = trimmed.indexOf(trimmed[0], 1)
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

function isAllowedManagedHookEnv(
  envEntries: readonly (readonly [string, string])[],
  scriptNames: ReadonlySet<string>,
  agentName: string,
  options: { runtimeHome?: boolean } = {}
): boolean {
  if (envEntries.length === 0) {
    return true
  }
  if (options.runtimeHome || envEntries.length > 1) {
    return false
  }
  const [key, value] = envEntries[0]
  if (agentName === 'cursor') {
    return (
      key === 'ORCA_CURSOR_HOOK_RESPONSE' &&
      (value === '{}' || value === '{"continue":true}' || value === '{"permission":"allow"}')
    )
  }
  if (agentName === 'copilot') {
    return key === 'ORCA_COPILOT_HOOK_EVENT' && COPILOT_EVENT_NAME.test(value)
  }
  if (agentName === 'antigravity' && scriptNames.has('antigravity-hook.sh')) {
    return key === 'ORCA_ANTIGRAVITY_EVENT' && ANTIGRAVITY_EVENT_NAMES.has(value)
  }
  return false
}

/** True only when Orca owns the entire command string, never for composite user commands. */
export function isOwnedManagedHookCommand(
  command: string,
  scriptNames: ReadonlySet<string>,
  agentName: string
): boolean {
  const isAllowedEnv = (
    envEntries: readonly (readonly [string, string])[],
    options?: { runtimeHome?: boolean }
  ): boolean => isAllowedManagedHookEnv(envEntries, scriptNames, agentName, options)
  const ctx: ManagedPathOwnershipContext = {
    scriptNames,
    agentName,
    nativeExeSuffix: NATIVE_EXE_SUFFIX,
    isManagedScriptPathValue,
    isAllowedEnv
  }
  const direct = parseManagedDirectShellCommand(command, scriptNames)
  return (
    (direct !== null && isAllowedEnv(direct.envEntries)) ||
    isManagedNativeExecutableCommand(command, agentName) ||
    isManagedWindowsCmdCommand(command, ctx) ||
    isManagedPowerShellEncodedCommand(command, ctx) ||
    // `shell: 'powershell'` entries carry the script unencoded.
    isManagedPowerShellScript(command, ctx) ||
    isManagedPosixWrapperCommand(command, ctx, {
      isManagedScriptPath,
      parseDirectShell: parseManagedDirectShellCommand
    })
  )
}
