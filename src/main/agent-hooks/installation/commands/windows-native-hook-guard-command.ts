import { win32 } from 'node:path'
import { quotePowerShellLiteral } from '../../../../shared/shell/launch/powershell-native-argument'
import { getSystem32ExePath } from '../../../windows/windows-command-paths'
import { MANAGED_HOOK_TIMEOUT_SECONDS } from '../configuration/hook-config-schema'
import type { HookCommandConfig } from '../configuration/hook-config-schema'
import { WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD } from '../scripts/hook-stdin-contract'
import { wrapWindowsDirectCmdHookCommand } from './windows-direct-cmd-hook-command'
import { wrapWindowsPowerShellEncodedCommand } from './windows-powershell-hook-launcher'

// A leading redirection keeps /c from stripping quotes; /v:off keeps `!` literal.
const CMD_PREFIX = ['/d', '/v:off', '/c', '2>nul'] as const
// A launch failure (missing, quarantined, policy-blocked exe) must read as a neutral hook reply.
const NEUTRAL_REPLY = ['||', '(echo', '{}&', 'exit', '0)'] as const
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

/** Recovers the exe path and agent from a guard entry, or null when the entry is not one. */
export function parseWindowsNativeHookGuard(
  command: string,
  args: readonly string[]
): { exePath: string; agent: string } | null {
  const fixed = [...CMD_PREFIX, null, null, ...NEUTRAL_REPLY]
  if (
    win32.basename(command).toLowerCase() !== 'cmd.exe' ||
    args.length !== fixed.length ||
    fixed.some((token, index) => token !== null && args[index] !== token)
  ) {
    return null
  }
  const [pathArgument, agent] = args.slice(CMD_PREFIX.length, CMD_PREFIX.length + 2)
  return AGENT_NAME.test(agent) ? { exePath: fromCmdPathArgument(pathArgument), agent } : null
}

const NATIVE_GUARD_COMMAND = /^([A-Za-z]:\/[A-Za-z0-9_.~/-]+) ([a-z0-9-]+)$/
const LEGACY_NATIVE_GUARD_COMMAND =
  /^([A-Za-z]:\\(?:[A-Za-z0-9_.~-]+\\)*System32\\cmd\.exe) \/d \/v:off \/c "2>nul ([A-Za-z]:\/[A-Za-z0-9_.~/-]+) ([a-z0-9-]+) \|\| \(echo \{\}& exit 0\)"$/i
const NATIVE_POWERSHELL_GUARD =
  /^if \(Test-Path -LiteralPath ('(?:[^']|'')+') -PathType Leaf\) \{ try \{ & \1 ('(?:[^']|'')+') \} catch \{\}; if \(\$LASTEXITCODE -eq 0\) \{ exit 0 \} \}; Write-Output '\{\}'; $/
const NATIVE_POWERSHELL_TAIL = `${WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD}; [Console]::In.ReadToEnd() | Out-Null; exit 0`

function unquotePowerShellLiteral(quoted: string): string {
  return quoted.slice(1, -1).replaceAll("''", "'")
}

/**
 * A whole command string for hosts that import only `command` and ignore `args`. Safe drive
 * paths stay a bare forward-slash invocation that works in cmd.exe, Git Bash and Windows
 * PowerShell 5.1; the native helper prints the neutral `{}` reply itself and never exits
 * nonzero. Other paths use an encoded PowerShell launcher so spaces and metacharacters need no
 * shell-specific quoting and a missing helper still answers.
 */
export function buildWindowsNativeHookGuardCommand(exePath: string, agent: string): string | null {
  if (!AGENT_NAME.test(agent)) {
    return null
  }
  const direct = wrapWindowsDirectCmdHookCommand(exePath)
  if (direct) {
    return `${direct} ${agent}`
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
