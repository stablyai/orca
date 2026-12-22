import { ORCA_SCRUB_SAFE_PANE_ENV } from '../../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { getSystem32ExePath } from '../../../windows/windows-command-paths'
import { MANAGED_HOOK_TIMEOUT_SECONDS } from '../configuration/hook-config-schema'
import type { HookCommandConfig } from '../configuration/hook-config-schema'

// Starting `/c` with `(` or `2>nul` keeps cmd from stripping quotes; `/v:off` keeps `!` literal.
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

/** Spaced paths are quoted by the host spawner; unspaced paths need cmd carets instead. */
export function toCmdPathArgument(path: string): string | null {
  if (!GUARDABLE_PATH.test(path)) {
    return null
  }
  if (/[ \t]/.test(path)) {
    return path.includes('%') ? null : path
  }
  return path.replace(CMD_ESCAPE, (char) => (char === '%' ? '%^' : `^${char}`))
}

const fromCmdPathArgument = (argument: string): string =>
  /[ \t]/.test(argument) ? argument : argument.replace(/\^(.)/g, '$1')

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
    args: [
      ...GUARDED_EXIST_PREFIX,
      pathArgument,
      '(2>nul',
      pathArgument,
      agent,
      ...GUARDED_NEUTRAL_SUFFIX
    ],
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

/** Recovers the exe path and agent from a guard entry (current or legacy), or null otherwise. */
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
