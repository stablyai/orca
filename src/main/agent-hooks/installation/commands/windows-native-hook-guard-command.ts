import { ORCA_SCRUB_SAFE_PANE_ENV } from '../../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import {
  POWERSHELL_TYPOGRAPHIC_SINGLE_QUOTES,
  quotePowerShellLiteral
} from '../../../../shared/shell/launch/powershell-native-argument'
import { getSystem32ExePath } from '../../../windows/windows-command-paths'
import { MANAGED_HOOK_TIMEOUT_SECONDS } from '../configuration/hook-config-schema'
import type { HookCommandConfig } from '../configuration/hook-config-schema'
import { WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD } from '../scripts/hook-stdin-contract'
import { wrapWindowsPowerShellEncodedCommand } from './windows-powershell-hook-launcher'

// A leading redirection keeps /c from stripping quotes; /v:off keeps `!` literal.
const CMD_FLAGS = ['/d', '/v:off', '/c'] as const
const CMD_PREFIX = [...CMD_FLAGS, '2>nul'] as const
// A launch failure (missing, quarantined, policy-blocked exe) must read as a neutral hook reply.
const NEUTRAL_REPLY = ['||', '(echo', '{}&', 'exit', '0)'] as const
const GUARDED_EXIST_PREFIX = [
  ...CMD_FLAGS,
  ...`(if not defined ORCA_PANE_KEY if not defined ${ORCA_SCRUB_SAFE_PANE_ENV} (echo {}& exit 0)) & if exist`.split(
    ' '
  )
] as const
const GUARDED_NEUTRAL_SUFFIX = '|| (echo {}& exit 0)) else (echo {}& exit 0)'.split(' ')
// Canonical System32 cmd.exe (including drive-root or spaced/Unicode SystemRoot); rejects arbitrary cmd.exe paths.
const CANONICAL_CMD_EXE_PATH = /^[A-Za-z]:\\(?:[^"<>|?*\p{Cc}]+\\)?System32\\cmd\.exe$/iu
// Characters Windows forbids in file names; UNC paths are not guarded.
const GUARDABLE_PATH = /^[A-Za-z]:\\[^"<>|?*\p{Cc}]+$/u
const CMD_ESCAPE = /[()&^,;=]|%(?![()&^,;=])/g
const AGENT_NAME = /^[a-z0-9-]+$/

/**
 * The host's spawner quotes an argument exactly when it holds whitespace, so a spaced path
 * reaches cmd quoted (and its exe sees one argv[0]); an unspaced one needs carets instead.
 */
export function toCmdPathArgument(path: string): string | null {
  if (!GUARDABLE_PATH.test(path)) {
    return null
  }
  if (/[ \t]/.test(path)) {
    // cmd expands %VAR% even inside quotes, where a caret cannot break the name.
    return path.includes('%') ? null : path
  }
  // `%^` defeats %VAR% expansion: the caret breaks the name lookup, then cmd drops it.
  return path.replace(CMD_ESCAPE, (char) => (char === '%' ? '%^' : `^${char}`))
}

function fromCmdPathArgument(argument: string): string {
  return /[ \t]/.test(argument) ? argument : argument.replace(/\^(.)/g, '$1')
}

/** Exec form keeps cmd.exe the parser whatever shell the host would pick for a string hook. */
export function buildWindowsNativeHookGuard(
  exePath: string,
  agent: string,
  env: NodeJS.ProcessEnv = process.env
): HookCommandConfig | null {
  const pathArgument = toCmdPathArgument(exePath)
  if (pathArgument === null || !AGENT_NAME.test(agent)) {
    return null
  }
  return {
    type: 'command',
    command: getSystem32ExePath('cmd.exe', env),
    args: [...CMD_PREFIX, pathArgument, agent, ...NEUTRAL_REPLY],
    timeout: MANAGED_HOOK_TIMEOUT_SECONDS
  }
}

function matchFixed(args: readonly string[], fixed: readonly (string | null)[]): boolean {
  return (
    args.length === fixed.length &&
    fixed.every((token, index) => token === null || args[index] === token)
  )
}

function parseGuardedPair(
  pathArg: string,
  agent: string
): { exePath: string; agent: string } | null {
  if (!AGENT_NAME.test(agent)) {
    return null
  }
  const exePath = fromCmdPathArgument(pathArg)
  return toCmdPathArgument(exePath) === pathArg ? { exePath, agent } : null
}

/** Recovers the exe path and agent from a guard entry (current or v-next pane-guarded), or null otherwise. */
export function parseWindowsNativeHookGuard(
  command: string,
  args: readonly string[]
): { exePath: string; agent: string } | null {
  if (!CANONICAL_CMD_EXE_PATH.test(command.trim())) {
    return null
  }
  const guardedFixed = [
    ...GUARDED_EXIST_PREFIX,
    null,
    '(2>nul',
    null,
    null,
    ...GUARDED_NEUTRAL_SUFFIX
  ]
  if (matchFixed(args, guardedFixed)) {
    const existArg = args[GUARDED_EXIST_PREFIX.length]
    const callIdx = GUARDED_EXIST_PREFIX.length + 2
    return existArg === args[callIdx] ? parseGuardedPair(existArg, args[callIdx + 1]) : null
  }
  return matchFixed(args, [...CMD_PREFIX, null, null, ...NEUTRAL_REPLY])
    ? parseGuardedPair(args[CMD_PREFIX.length], args[CMD_PREFIX.length + 1])
    : null
}

const NATIVE_GUARD_COMMAND = /^([A-Za-z]:\/[A-Za-z0-9_.~/-]+) ([a-z0-9-]+)$/
const LEGACY_NATIVE_GUARD_COMMAND =
  /^([A-Za-z]:\\(?:[A-Za-z0-9_.~-]+\\)*System32\\cmd\.exe) \/d \/v:off \/c "2>nul ([A-Za-z]:\/[A-Za-z0-9_.~/-]+) ([a-z0-9-]+) \|\| \(echo \{\}& exit 0\)"$/i
const NATIVE_POWERSHELL_GUARD =
  /^if \(Test-Path -LiteralPath ('(?:[^']|'')+') -PathType Leaf\) \{ try \{ & \1 ('(?:[^']|'')+') \} catch \{\}; if \(\$LASTEXITCODE -eq 0\) \{ exit 0 \} \}; Write-Output '\{\}'; $/
const NATIVE_POWERSHELL_TAIL = `${WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD}; [Console]::In.ReadToEnd() | Out-Null; exit 0`

const SINGLE_QUOTES_PAIR = new RegExp(`(['${POWERSHELL_TYPOGRAPHIC_SINGLE_QUOTES}])\\1`, 'gu')

function unquotePowerShellLiteral(quoted: string): string {
  return quoted.slice(1, -1).replace(SINGLE_QUOTES_PAIR, '$1')
}

/**
 * A whole command string for hosts that import only `command` and ignore `args`. The encoded
 * PowerShell launcher runs the same under cmd.exe, Git Bash and Windows PowerShell 5.1, handles
 * spaces and metacharacters without shell-specific quoting, and answers `{}` when the helper is
 * missing or cannot start (the native helper itself still answers on success).
 */
export function buildWindowsNativeHookGuardCommand(exePath: string, agent: string): string | null {
  if (!AGENT_NAME.test(agent)) {
    return null
  }
  const quotedExe = quotePowerShellLiteral(exePath)
  const quotedAgent = quotePowerShellLiteral(agent)
  const script =
    `if (Test-Path -LiteralPath ${quotedExe} -PathType Leaf) { try { & ${quotedExe} ${quotedAgent} } catch {}; if ($LASTEXITCODE -eq 0) { exit 0 } }; ` +
    `Write-Output '{}'; ${NATIVE_POWERSHELL_TAIL}`
  return wrapWindowsPowerShellEncodedCommand(script)
}

/** Recovers the exe path and agent from a command-only guard entry, or null when not one. */
export function parseWindowsNativeHookGuardCommand(
  command: string
): { exePath: string; agent: string } | null {
  const trimmed = command.trim()
  const direct = trimmed.match(NATIVE_GUARD_COMMAND)
  if (direct) {
    return { exePath: direct[1]!.replaceAll('/', '\\'), agent: direct[2]! }
  }
  const legacy = trimmed.match(LEGACY_NATIVE_GUARD_COMMAND)
  if (legacy) {
    return { exePath: legacy[2]!.replaceAll('/', '\\'), agent: legacy[3]! }
  }
  return null
}

/** Recovers the exe path and agent from a decoded PowerShell guard command, or null. */
export function parseWindowsNativeHookGuardPowerShellScript(
  script: string
): { exePath: string; agent: string } | null {
  const trimmed = script.trim()
  if (!trimmed.endsWith(NATIVE_POWERSHELL_TAIL)) {
    return null
  }
  const head = trimmed.slice(0, -NATIVE_POWERSHELL_TAIL.length)
  const match = head.match(NATIVE_POWERSHELL_GUARD)
  if (!match) {
    return null
  }
  const agent = unquotePowerShellLiteral(match[2]!)
  return AGENT_NAME.test(agent) ? { exePath: unquotePowerShellLiteral(match[1]!), agent } : null
}
