import { win32 } from 'node:path'
import { getSystem32ExePath } from '../../../windows/windows-command-paths'
import { MANAGED_HOOK_TIMEOUT_SECONDS } from '../configuration/hook-config-schema'
import type { HookCommandConfig } from '../configuration/hook-config-schema'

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
