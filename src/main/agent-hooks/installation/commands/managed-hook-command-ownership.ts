import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from './windows-native-hook-executable'
import { isOrcaPosixCondition, unquoteSinglePosixToken } from './posix-condition-clauses'
import { POSIX_HOOK_ASYNC_FLAG, POSIX_PANE_EARLY_EXIT_PREFIXES } from './posix-hook-command'
import { HOOK_PARENT_CAPTURE } from '../scripts/hook-process-capture'
import {
  MANAGED_HOOK_NEUTRAL_STDOUT_LITERALS,
  POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_DRAIN_COMMAND,
  WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD
} from '../scripts/hook-stdin-contract'
import {
  isManagedPowerShellEncodedCommand,
  isManagedPowerShellScript,
  isManagedWindowsCmdCommand,
  type ManagedPathOwnershipContext
} from './windows-hook-command-ownership'

const SHELL_METACHAR_PATTERN = /[;&|<>\r\n`]|(?:\$\()/
const DIRECT_POSIX_SHELL_PREFIX = /^(?:\/bin\/sh|sh|bash)[ \t]+/
const SIMPLE_ENV_ASSIGNMENT =
  /^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'(?:\\''[^']*')*|"[^"\r\n`$]*"|[^\s;&|<>\r\n`"'$]+)[ \t]+/
const CODEX_FORM_MARKER_PREFIX = /^:\s+orca-agent-hook-form=\d+;\s*/
// Historical fallbacks Orca previously wrote before #45522 (Cursor) and #44660 (Antigravity PreToolUse).
const HISTORICAL_FALLBACK_STDOUT_LITERALS = [
  '{"permission":"allow"}',
  '{"decision":"ask"}'
] as const
const POSIX_FALLBACK_PRINTF_PREFIXES: readonly string[] = [
  ...MANAGED_HOOK_NEUTRAL_STDOUT_LITERALS,
  ...HISTORICAL_FALLBACK_STDOUT_LITERALS
]
  .map((literal) => `printf '%s\\n' ${quotePosixShell(literal)};`)
  .concat("printf '{}\\n';")

export const NATIVE_EXE_SUFFIX = new RegExp(
  `(?:^|/)agent-hooks/${escapeRegExp(WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME)}$`
)

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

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

function isManagedDirectShellCommand(command: string, scriptNames: ReadonlySet<string>): boolean {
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
  return isManagedScriptPath(withoutShell, scriptNames)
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
  for (const prefix of POSIX_FALLBACK_PRINTF_PREFIXES) {
    if (rest.startsWith(prefix)) {
      rest = rest.slice(prefix.length).trimStart()
      break
    }
  }
  if (rest.startsWith(WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD)) {
    rest = rest.slice(WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD.length).trimStart()
    if (rest.startsWith(';')) {
      rest = rest.slice(1).trimStart()
    }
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
  const match = fallback
    .trim()
    .match(
      /^case\s+"\$\{OSTYPE-\}"\s+in\s+msys\*\|cygwin\*\|win32\*\)\s+([\s\S]+?)\s+;;\s+\*\)\s+([\s\S]+?)\s+;;\s+esac$/
    )
  return match !== null && isOrcaPosixFallback(match[1]) && isOrcaPosixFallback(match[2])
}

function isOrcaRuntimeHomeWindowsBranch(branch: string, ctx: ManagedPathOwnershipContext): boolean {
  const outer = branch
    .trim()
    .match(
      /^if\s+(?:\[\s+-n\s+"\$\{ORCA_PANE_KEY-\}\$\{ORCA_AGENT_PANE-\}"\s+\]\s+&&\s+)?\[\s+-f\s+("\$\{HOME-\}\/\.orca\/agent-hooks\/[^"]+")\s+\];\s+then\s+case\s+"\$\{HOME-\}"\s+in\s+[\s\S]+?\)\s+if\s+\[\s+-f\s+"\$\{SYSTEMROOT-\}\/System32\/WindowsPowerShell\/v1\.0\/powershell\.exe"\s+\];\s+then\s+([\s\S]+?);\s+else\s+([\s\S]+?);\s+fi\s+;;\s+\*\)\s+("\$\{HOME-\}\/\.orca\/agent-hooks\/[^"]+")\s+;;\s+esac;\s+else\s+([\s\S]+?);\s+fi$/
    )
  return (
    outer !== null &&
    isManagedScriptPath(outer[1], ctx.scriptNames) &&
    isManagedPowerShellEncodedCommand(outer[2], ctx) &&
    isOrcaPosixFallback(outer[3]) &&
    isManagedScriptPath(outer[4], ctx.scriptNames) &&
    isOrcaPosixFallback(outer[5])
  )
}

function isManagedPosixIfWrapper(command: string, scriptNames: ReadonlySet<string>): boolean {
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
    const nextElif = afterThen.indexOf('; elif ')
    const nextElse = afterThen.indexOf('; else ')
    const nextIdx =
      nextElif !== -1 && (nextElse === -1 || nextElif < nextElse) ? nextElif : nextElse
    const body = nextIdx === -1 ? afterThen : afterThen.slice(0, nextIdx)
    if (
      !isOrcaPosixCondition(condition, (path) => isManagedScriptPath(path, scriptNames)) ||
      !isManagedDirectShellCommand(body, scriptNames)
    ) {
      return false
    }
    hasManagedBranch = true
    rest = nextIdx === -1 ? '' : afterThen.slice(nextIdx)
  }
  return hasManagedBranch
}

function stripLeadingPosixWrapperPrefixes(command: string): string {
  let rest = command
  const hadFormMarker = CODEX_FORM_MARKER_PREFIX.test(rest)
  if (hadFormMarker) {
    rest = rest.replace(CODEX_FORM_MARKER_PREFIX, '')
  }
  const hadParentCapture = !hadFormMarker && rest.startsWith(HOOK_PARENT_CAPTURE)
  if (hadParentCapture) {
    rest = rest.slice(HOOK_PARENT_CAPTURE.length)
  }
  // Historical async entries exported before the wrapper; current ones export after the pane exit.
  const hadLegacyAsync =
    !hadFormMarker && !hadParentCapture && rest.startsWith(POSIX_HOOK_ASYNC_FLAG)
  if (hadLegacyAsync) {
    rest = rest.slice(POSIX_HOOK_ASYNC_FLAG.length)
  }
  let hadPaneExit = false
  if (!hadLegacyAsync) {
    for (const exitPrefix of POSIX_PANE_EARLY_EXIT_PREFIXES) {
      if (rest.startsWith(exitPrefix)) {
        rest = rest.slice(exitPrefix.length)
        hadPaneExit = true
        break
      }
    }
  }
  if (
    hadPaneExit &&
    !hadFormMarker &&
    !hadParentCapture &&
    rest.startsWith(POSIX_HOOK_ASYNC_FLAG)
  ) {
    rest = rest.slice(POSIX_HOOK_ASYNC_FLAG.length)
  }
  return rest
}

function isManagedPosixWrapperCommand(command: string, ctx: ManagedPathOwnershipContext): boolean {
  let rest = command.trim()
  if (rest.startsWith('/bin/sh -c ')) {
    const unwrapped = unquoteSinglePosixToken(rest.slice('/bin/sh -c '.length))
    if (!unwrapped) {
      return false
    }
    rest = unwrapped.trim()
  }
  rest = stripLeadingPosixWrapperPrefixes(rest)

  const runtimeHomeMatch = rest.match(
    /^if\s+\[\s+-z\s+"\$\{HOME-\}"\s+\];\s+then\s+([\s\S]+?);\s+else\s+case\s+"\$\{OSTYPE-\}"\s+in\s+msys\*\|cygwin\*\|win32\*\)\s+([\s\S]+?)\s+;;\s+\*\)\s+(if\s+[\s\S]+?)\s+;;\s+esac;\s+fi$/
  )
  if (runtimeHomeMatch) {
    return (
      isOrcaRuntimeHomeFallback(runtimeHomeMatch[1]) &&
      isOrcaRuntimeHomeWindowsBranch(runtimeHomeMatch[2], ctx) &&
      isManagedPosixIfWrapper(runtimeHomeMatch[3], ctx.scriptNames)
    )
  }

  return isManagedPosixIfWrapper(rest, ctx.scriptNames)
}

/** True only when Orca owns the entire command string, never for composite user commands. */
export function isOwnedManagedHookCommand(
  command: string,
  scriptNames: ReadonlySet<string>,
  agentName: string
): boolean {
  const ctx: ManagedPathOwnershipContext = {
    scriptNames,
    agentName,
    nativeExeSuffix: NATIVE_EXE_SUFFIX,
    isManagedScriptPathValue
  }
  return (
    isManagedDirectShellCommand(command, scriptNames) ||
    isManagedNativeExecutableCommand(command, agentName) ||
    isManagedWindowsCmdCommand(command, ctx) ||
    isManagedPowerShellEncodedCommand(command, ctx) ||
    // `shell: 'powershell'` entries carry the script unencoded.
    isManagedPowerShellScript(command, ctx) ||
    isManagedPosixWrapperCommand(command, ctx)
  )
}
