import { COPILOT_EVENTS } from '../../../copilot/copilot-managed-hook-definitions'
import {
  WINDOWS_HOOK_PERMISSION_ANSWER_ARGUMENT,
  WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME
} from './windows-native-hook-executable'
import { isOrcaPosixCondition, unquoteSinglePosixToken } from './posix-condition-clauses'
import { POSIX_HOOK_ASYNC_FLAG } from './posix-hook-command'
import { parseWindowsGuardedCmdHookCommandDetails } from './windows-guarded-cmd-hook-command'
import { parseOrcaRuntimeHomeCommand } from './runtime-home-hook-command'
import {
  isManagedPowerShellEncodedCommand,
  isManagedPowerShellScript,
  type PowerShellOwnershipDeps
} from './windows-powershell-hook-launcher'
import { HOOK_PARENT_CAPTURE } from '../scripts/hook-process-capture'
import {
  POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_DRAIN_COMMAND,
  WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD
} from '../scripts/hook-stdin-contract'

const SHELL_METACHAR_PATTERN = /[;&|<>\r\n`]|(?:\$\()/
const DIRECT_POSIX_SHELL_PREFIX = /^(?:\/bin\/sh|sh|bash)[ \t]+/
const SIMPLE_ENV_ASSIGNMENT =
  /^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'(?:\\''[^']*')*|"[^"\r\n`$]*"|[^\s;&|<>\r\n`"'$]+)[ \t]+/
const POSIX_WRAPPER_LEADING_PREFIXES = [
  new RegExp(`^${escapeRegExp(POSIX_HOOK_ASYNC_FLAG)}`),
  /^:\s+orca-agent-hook-form=\d+;\s*/,
  new RegExp(`^${escapeRegExp(HOOK_PARENT_CAPTURE)}`),
  /^\[ -n "\$\{ORCA_PANE_KEY-[^"\r\n]*" \]\s*\|\|\s*exit 0;\s*/
]
const COPILOT_EVENT_SET: ReadonlySet<string> = new Set(COPILOT_EVENTS)
const WINDOWS_CMD_CODEX_LAUNCHER =
  /^(?:[^\s;&|<>\r\n"']*[\\/])?cmd(?:\.exe)?\s+--%\s+\/d\s+\/v:off\s+\/c\s+@"([^"\r\n]+)"$/i
const WINDOWS_CMD_DIRECT_LAUNCHER =
  /^(?:[^\s;&|<>\r\n"']*[\\/])?cmd(?:\.exe)?\s+\/d\s+\/c\s+([^\s;&|<>\r\n"']+)(?:\s+([A-Za-z0-9_.-]+))?$/i

export const NATIVE_EXE_SUFFIX = new RegExp(
  `(?:^|/)agent-hooks/${escapeRegExp(WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME)}$`
)
const CLAUDE_PERMISSION_ANSWER_CMD = new RegExp(
  `\\.cmd ${WINDOWS_HOOK_PERMISSION_ANSWER_ARGUMENT}$`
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

function isManagedDirectShellCommand(
  command: string,
  scriptNames: ReadonlySet<string>,
  exactRawPath?: string
): boolean {
  let rest = command.trim()
  if (rest.startsWith(HOOK_PARENT_CAPTURE)) {
    rest = rest.slice(HOOK_PARENT_CAPTURE.length).trimStart()
  }
  while (SIMPLE_ENV_ASSIGNMENT.test(rest)) {
    rest = rest.replace(SIMPLE_ENV_ASSIGNMENT, '')
  }
  if (rest.endsWith(' || :')) {
    rest = rest.slice(0, -' || :'.length).trimEnd()
  }
  const withoutShell = rest.replace(DIRECT_POSIX_SHELL_PREFIX, '')
  return exactRawPath !== undefined
    ? withoutShell === exactRawPath
    : isManagedScriptPath(withoutShell, scriptNames)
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

function isOrcaPosixFallback(fallback: string): boolean {
  let rest = fallback.trim()
  rest = rest.replace(/^printf[ \t]+'%s\\n'[ \t]+'[^']*'(?:\\''[^']*')*;\s*/, '')
  rest = rest.replace(/^printf[ \t]+'\{\}\\n';\s*/, '')
  if (rest.startsWith(WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD)) {
    rest = rest
      .slice(WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD.length)
      .trimStart()
      .replace(/^;\s*/, '')
  }
  if (rest.endsWith("; printf '{}\\n'")) {
    rest = rest.slice(0, -"; printf '{}\\n'".length).trimEnd()
  }
  return (
    rest === '' ||
    rest === ':' ||
    rest === 'exit 0' ||
    rest === POSIX_HOOK_STDIN_DRAIN_COMMAND ||
    rest === POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND ||
    rest === POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND ||
    /^cat[ \t]+>\/dev\/null[ \t]+2>&1[ \t]*\|\|[ \t]*:$/.test(rest)
  )
}

function isOrcaRuntimeHomeFallback(fallback: string): boolean {
  const s = fallback.trim()
  const pre = 'case "${OSTYPE-}" in msys*|cygwin*|win32*) '
  const i = s.startsWith(pre) && s.endsWith(' ;; esac') ? s.indexOf(' ;; *) ', pre.length) : -1
  return (
    i !== -1 &&
    isOrcaPosixFallback(s.slice(pre.length, i)) &&
    isOrcaPosixFallback(s.slice(i + 7, -8))
  )
}

function isManagedPosixIfWrapper(
  command: string,
  scriptNames: ReadonlySet<string>,
  exactRawPath?: string
): boolean {
  const trimmed = command.trim()
  if (!trimmed.startsWith('if ') || !trimmed.endsWith('; fi')) {
    return false
  }
  let rest = trimmed.slice('if '.length, -'; fi'.length)
  let isFirst = true
  let hasManagedBranch = false
  while (rest.length > 0) {
    if (!isFirst && rest.startsWith('; else ')) {
      return hasManagedBranch && isOrcaPosixFallback(rest.slice('; else '.length))
    }
    if (!isFirst) {
      if (!rest.startsWith('; elif ')) {
        return false
      }
      rest = rest.slice('; elif '.length)
    }
    isFirst = false
    const thenIdx = rest.indexOf('; then ')
    if (thenIdx === -1) {
      return false
    }
    const condition = rest.slice(0, thenIdx)
    const afterThen = rest.slice(thenIdx + '; then '.length)
    const nextIdx = afterThen.search(/; (?:elif|else) /)
    const body = nextIdx === -1 ? afterThen : afterThen.slice(0, nextIdx)
    const pathMatches =
      exactRawPath !== undefined
        ? (path: string) => path === exactRawPath
        : (path: string) => isManagedScriptPath(path, scriptNames)
    if (
      !isOrcaPosixCondition(condition, pathMatches) ||
      !isManagedDirectShellCommand(body, scriptNames, exactRawPath)
    ) {
      return false
    }
    hasManagedBranch = true
    rest = nextIdx === -1 ? '' : afterThen.slice(nextIdx)
  }
  return hasManagedBranch
}

function isManagedPosixWrapperCommand(command: string, deps: PowerShellOwnershipDeps): boolean {
  let rest = command.trim()
  if (rest.startsWith('/bin/sh -c ')) {
    const unwrapped = unquoteSinglePosixToken(rest.slice('/bin/sh -c '.length))
    if (!unwrapped) {
      return false
    }
    rest = unwrapped.trim()
  }
  for (const prefix of POSIX_WRAPPER_LEADING_PREFIXES) {
    rest = rest.replace(prefix, '')
  }
  const runtimeHome = parseOrcaRuntimeHomeCommand(rest)
  if (runtimeHome) {
    const [missing, winScript, psInv, psFb, winFb, posix, scriptBase] = runtimeHome
    const exactPosixOperand = `"\${HOME-}/.orca/agent-hooks/${scriptBase}.sh"`
    return (
      isOrcaRuntimeHomeFallback(missing) &&
      isManagedScriptPath(winScript, deps.scriptNames) &&
      isManagedPowerShellEncodedCommand(psInv, deps) &&
      isOrcaPosixFallback(psFb) &&
      isOrcaPosixFallback(winFb) &&
      isManagedPosixIfWrapper(posix, deps.scriptNames, exactPosixOperand)
    )
  }
  return isManagedPosixIfWrapper(rest, deps.scriptNames)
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
    isAllowedBatchArg
  }
  return (
    isManagedDirectShellCommand(
      agentName === 'claude' ? command.replace(CLAUDE_PERMISSION_ANSWER_CMD, '.cmd') : command,
      scriptNames
    ) ||
    isManagedNativeExecutableCommand(command, agentName) ||
    isManagedWindowsCmdCommand(command, scriptNames, agentName) ||
    isManagedPowerShellEncodedCommand(command, deps) ||
    // `shell: 'powershell'` entries carry the script unencoded.
    isManagedPowerShellScript(command, deps) ||
    isManagedPosixWrapperCommand(command, deps)
  )
}
