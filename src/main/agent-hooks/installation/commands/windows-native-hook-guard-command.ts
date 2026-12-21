import { ORCA_SCRUB_SAFE_PANE_ENV } from '../../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { getSystem32ExePath } from '../../../windows/windows-command-paths'
import { MANAGED_HOOK_TIMEOUT_SECONDS } from '../configuration/hook-config-schema'
import type { HookCommandConfig } from '../configuration/hook-config-schema'

// Starting `/c` with `(` or `2>nul` keeps cmd from stripping quotes; `/v:off` keeps `!` literal.
const CMD_FLAGS = ['/d', '/v:off', '/c'] as const
const PANE_GUARD_ARGS = [
  '(if',
  'not',
  'defined',
  'ORCA_PANE_KEY',
  'if',
  'not',
  'defined',
  ORCA_SCRUB_SAFE_PANE_ENV,
  '(echo',
  '{}&',
  'exit',
  '0))',
  '&'
] as const
const LEGACY_CMD_PREFIX = [...CMD_FLAGS, '2>nul'] as const
const LEGACY_NEUTRAL_REPLY = ['||', '(echo', '{}&', 'exit', '0)'] as const
const GUARDED_EXIST_PREFIX = [...CMD_FLAGS, ...PANE_GUARD_ARGS, 'if', 'exist'] as const
const GUARDED_CALL_INFIX = ['(2>nul'] as const
// Missing or blocked exe must still yield a neutral hook reply.
const GUARDED_NEUTRAL_SUFFIX = [
  '||',
  '(echo',
  '{}&',
  'exit',
  '0))',
  'else',
  '(echo',
  '{}&',
  'exit',
  '0)'
] as const
// Canonical System32 cmd.exe path so arbitrary cmd.exe wrappers are never claimed as Orca-owned.
const CANONICAL_CMD_EXE_PATH = /^[A-Za-z]:\\(?:[A-Za-z0-9_.~-]+\\)*System32\\cmd\.exe$/i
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
    args: [
      ...GUARDED_EXIST_PREFIX,
      pathArgument,
      ...GUARDED_CALL_INFIX,
      pathArgument,
      agent,
      ...GUARDED_NEUTRAL_SUFFIX
    ],
    timeout: MANAGED_HOOK_TIMEOUT_SECONDS
  }
}

function matchGuardedExistArgs(args: readonly string[]): { exePath: string; agent: string } | null {
  const fixed = [
    ...GUARDED_EXIST_PREFIX,
    null,
    ...GUARDED_CALL_INFIX,
    null,
    null,
    ...GUARDED_NEUTRAL_SUFFIX
  ]
  if (
    args.length !== fixed.length ||
    fixed.some((token, index) => token !== null && args[index] !== token)
  ) {
    return null
  }
  const existPathArg = args[GUARDED_EXIST_PREFIX.length]
  const callPathIdx = GUARDED_EXIST_PREFIX.length + 1 + GUARDED_CALL_INFIX.length
  const callPathArg = args[callPathIdx]
  const agent = args[callPathIdx + 1]
  if (existPathArg !== callPathArg || !AGENT_NAME.test(agent)) {
    return null
  }
  const exePath = fromCmdPathArgument(existPathArg)
  return toCmdPathArgument(exePath) === existPathArg ? { exePath, agent } : null
}

function matchLegacyArgs(args: readonly string[]): { exePath: string; agent: string } | null {
  const fixed = [...LEGACY_CMD_PREFIX, null, null, ...LEGACY_NEUTRAL_REPLY]
  if (
    args.length !== fixed.length ||
    fixed.some((token, index) => token !== null && args[index] !== token)
  ) {
    return null
  }
  const [pathArgument, agent] = args.slice(LEGACY_CMD_PREFIX.length, LEGACY_CMD_PREFIX.length + 2)
  if (!AGENT_NAME.test(agent)) {
    return null
  }
  const exePath = fromCmdPathArgument(pathArgument)
  return toCmdPathArgument(exePath) === pathArgument ? { exePath, agent } : null
}

/** Recovers the exe path and agent from a guard entry (current or legacy), or null otherwise. */
export function parseWindowsNativeHookGuard(
  command: string,
  args: readonly string[]
): { exePath: string; agent: string } | null {
  if (!CANONICAL_CMD_EXE_PATH.test(command.trim())) {
    return null
  }
  return matchGuardedExistArgs(args) ?? matchLegacyArgs(args)
}
