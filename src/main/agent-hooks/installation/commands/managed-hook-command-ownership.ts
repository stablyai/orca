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

const SHELL_METACHAR_PATTERN = /[;&|<>\r\n`]|(?:\$\()/
const DIRECT_POSIX_SHELL_PREFIX = /^(?:\/bin\/sh|sh|bash)[ \t]+/
const SIMPLE_ENV_ASSIGNMENT =
  /^([A-Za-z_][A-Za-z0-9_]*)=('[^']*'(?:\\''[^']*')*|"[^"\r\n`$]*"|[^\s;&|<>\r\n`"'$]+)[ \t]+/

export const NATIVE_EXE_SUFFIX = new RegExp(
  `(?:^|/)agent-hooks/${WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
)

const NATIVE_EXE_NAMES = new Set([WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME])
const RUNTIME_HOME_MANAGED_DIR = '${HOME-}/.orca/agent-hooks'

function matchesManagedPathInDir(
  pathValue: string,
  expectedNames: ReadonlySet<string>,
  managedDir: string,
  allowRuntimeHome: boolean
): boolean {
  const normalized = pathValue.replaceAll('\\', '/')
  const slashIdx = normalized.lastIndexOf('/')
  if (slashIdx === -1 || !expectedNames.has(normalized.slice(slashIdx + 1))) {
    return false
  }
  const dir = normalized.slice(0, slashIdx)
  const target = managedDir.replaceAll('\\', '/').replace(/\/+$/, '')
  const foldCase = process.platform === 'win32' || /^[A-Za-z]:\//.test(dir)
  return (
    (foldCase ? dir.toLowerCase() === target.toLowerCase() : dir === target) ||
    (allowRuntimeHome && dir === RUNTIME_HOME_MANAGED_DIR)
  )
}

export function isManagedScriptPathValue(
  pathValue: string,
  scriptNames: ReadonlySet<string>,
  managedDir?: string
): boolean {
  if (managedDir !== undefined) {
    return matchesManagedPathInDir(pathValue, scriptNames, managedDir, true)
  }
  const match = pathValue.replaceAll('\\', '/').match(/(?:^|\/)agent-hooks\/([^/]+)$/)
  return match !== null && scriptNames.has(match[1])
}

export function isManagedNativeExePathValue(exePath: string, managedDir?: string): boolean {
  return managedDir !== undefined
    ? matchesManagedPathInDir(exePath, NATIVE_EXE_NAMES, managedDir, false)
    : NATIVE_EXE_SUFFIX.test(exePath.replaceAll('\\', '/'))
}

function isManagedScriptPath(
  rawPath: string,
  scriptNames: ReadonlySet<string>,
  managedDir?: string
): boolean {
  const unquoted = unquoteSinglePosixToken(rawPath)
  return unquoted !== null && isManagedScriptPathValue(unquoted, scriptNames, managedDir)
}

function parseManagedDirectShellCommand(
  command: string,
  scriptNames: ReadonlySet<string>,
  managedDir?: string
): { env: Record<string, string> } | null {
  let rest = command.trim()
  if (rest.startsWith(HOOK_PARENT_CAPTURE)) {
    rest = rest.slice(HOOK_PARENT_CAPTURE.length).trimStart()
  }
  const env: Record<string, string> = {}
  for (;;) {
    const envMatch = rest.match(SIMPLE_ENV_ASSIGNMENT)
    if (!envMatch) {
      break
    }
    const unquoted = unquoteSinglePosixToken(envMatch[2])
    if (unquoted !== null) {
      env[envMatch[1]] = unquoted
    }
    rest = rest.slice(envMatch[0].length)
  }
  if (rest.endsWith(' || :')) {
    rest = rest.slice(0, -' || :'.length).trimEnd()
  }
  const withoutShell = rest.replace(DIRECT_POSIX_SHELL_PREFIX, '')
  return isManagedScriptPath(withoutShell, scriptNames, managedDir) ? { env } : null
}

function isManagedNativeExecutableCommand(
  command: string,
  agentName: string,
  managedDir?: string
): boolean {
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
  if (!isManagedNativeExePathValue(exeToken, managedDir)) {
    return false
  }
  const args = rest.trim().split(/\s+/).filter(Boolean)
  if (args.length === 0 || args[0] !== agentName) {
    return false
  }
  return args.length === 1 || (args.length === 2 && /^[A-Za-z0-9_.-]+$/.test(args[1]))
}

/** True only when Orca owns the entire command string, never for composite user commands. */
export function isOwnedManagedHookCommand(
  command: string,
  scriptNames: ReadonlySet<string>,
  agentName: string,
  managedDir?: string
): boolean {
  const ctx: ManagedPathOwnershipContext = {
    scriptNames,
    agentName,
    nativeExeSuffix: NATIVE_EXE_SUFFIX,
    isManagedScriptPathValue: (pathValue, names) =>
      isManagedScriptPathValue(pathValue, names, managedDir),
    isManagedNativeExePath: (exePath) => isManagedNativeExePathValue(exePath, managedDir)
  }
  return (
    parseManagedDirectShellCommand(command, scriptNames, managedDir) !== null ||
    isManagedNativeExecutableCommand(command, agentName, managedDir) ||
    isManagedWindowsCmdCommand(command, ctx) ||
    isManagedPowerShellEncodedCommand(command, ctx) ||
    // `shell: 'powershell'` entries carry the script unencoded.
    isManagedPowerShellScript(command, ctx) ||
    isManagedPosixWrapperCommand(command, ctx, {
      isManagedScriptPath: (rawPath, names) => isManagedScriptPath(rawPath, names, managedDir),
      parseDirectShell: (cmd, names) => parseManagedDirectShellCommand(cmd, names, managedDir)
    })
  )
}
