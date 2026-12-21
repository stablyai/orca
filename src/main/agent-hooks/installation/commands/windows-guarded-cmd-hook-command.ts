import { ORCA_SCRUB_SAFE_PANE_ENV } from '../../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { getSystem32ExePath } from '../../../windows/windows-command-paths'
import { isSafeUnicodeWindowsBatchHookPath, wrapWindowsHookCommand } from './windows-hook-command'

// Strict ASCII drive-letter file path with no spaces, quotes, wildcards, double backslashes,
// trailing slashes, extra colons, or cmd.exe/PowerShell metacharacters.
const SAFE_WINDOWS_CMD_FILE_PATH = /^[A-Za-z]:\\(?:[A-Za-z0-9_.~-]+\\)*[A-Za-z0-9_.~-]+$/
const SAFE_WINDOWS_CMD_EXE_PATH = /^[A-Za-z]:\\(?:[A-Za-z0-9_.~-]+\\)*System32\\cmd\.exe$/i
const SAFE_ORCA_MANAGED_WINDOWS_CMD_PATH =
  /^[A-Za-z]:\\(?:[A-Za-z0-9_.~-]+\\)*\.orca\\agent-hooks\\[A-Za-z0-9_.~-]+$/i
const ORCA_AGENT_HOOKS_SEGMENT = /(?:^|[\\/])\.orca[\\/]agent-hooks[\\/][^\\/\s"']+$/i

const GUARDED_CMD_PATTERN =
  /^([^\s;&|<>\r\n"']+)\s+\/d\s+\/v:off\s+\/c\s+"if exist ([^\s;&|<>\r\n"'()^%!]+) \(call ([^\s;&|<>\r\n"'()^%!]+) 2>nul \|\| exit \/b 0\)(?: else \(echo \{\}\))?"$/i
const UNQUOTED_GUARDED_CMD_PATTERN =
  /^([^\s;&|<>\r\n"']+)\s+\/d\s+\/v:off\s+\/c\s+if exist ([^\s;&|<>\r\n"'()^%!]+) \(call ([^\s;&|<>\r\n"'()^%!]+) 2\^>nul \^\|\^\| exit \/b 0\)(?: else \(echo \{\}\))?$/i

const SAFE_WINDOWS_CMD_EXE_FORWARD_PATH = /^[A-Za-z]:\/(?:[A-Za-z0-9_.~-]+\/)*System32\/cmd\.exe$/i
const SAFE_ORCA_MANAGED_WINDOWS_ARGV_PATH =
  /^[A-Za-z]:\\(?:[^\\/"'%&|^()<>!;,=\p{Cc}]+\\)*\.orca\\agent-hooks\\[^\\/"'%&|^()<>!;,=\p{Cc}]+$/iu
const CURSOR_PROMPT_FALLBACK = '{"continue":true}'
const CURSOR_PROMPT_WRAPPER_SUFFIX = '\\cursor-before-submit-prompt-hook.cmd'
const PANE_CHECK_SOURCE = `if not defined ORCA_PANE_KEY if not defined ${ORCA_SCRUB_SAFE_PANE_ENV}`
const PATH_TOKEN = '([^\\s;&|<>\\r\\n"\'()^%!]+)'
const ARGV_PATH_TOKEN = "'([^'\"%&|^()<>!;,=\\r\\n]+)'"
const FALLBACK_TOKEN = '(\\{\\}|\\{"continue":true\\})'
const EXE_PREFIX = '([^\\s;&|<>\\r\\n"\']+)\\s+\\/d\\s+\\/v:off\\s+\\/c\\s+'
const SN_EXE = '([^\\s;&|<>\\r\\n"\']+)\\s+\\/d\\/v:off\\/c\\s+'
const ARGV_EXE = "'([^\\s;&|<>\\r\\n\"']+)'\\s+\\/d\\s+\\/v:off\\s+\\/c\\s+"

const buildPanePattern = (p: string, q: string, a: string, g: string, o: string, path: string) =>
  new RegExp(
    `^${p}${q}\\(${PANE_CHECK_SOURCE} (?:exit 0|\\(echo ${FALLBACK_TOKEN}${a} exit 0\\))\\) ${a} if exist ${path} \\(call ${path}(?:\\s+([A-Za-z0-9_.-]+))? 2${g}nul ${o} exit /b 0\\)(?: else \\(echo ${FALLBACK_TOKEN}\\))?${q}$`,
    'i'
  )

export type WindowsGuardedCmdQuoting =
  | 'unquoted'
  | 'quoted'
  | 'shell-neutral'
  | 'argv'
  | 'cmd-inline'

export type ParsedWindowsGuardedCmd = {
  scriptPath: string
  args: string[]
  quoting: WindowsGuardedCmdQuoting
  hasPaneGuard: boolean
}

const PANE_GUARDED_PATTERNS: readonly [WindowsGuardedCmdQuoting, RegExp][] = [
  ['unquoted', buildPanePattern(EXE_PREFIX, '', '\\^&', '\\^>', '\\^\\|\\^\\|', PATH_TOKEN)],
  ['quoted', buildPanePattern(EXE_PREFIX, '"', '&', '>', '\\|\\|', PATH_TOKEN)],
  ['shell-neutral', buildPanePattern(SN_EXE, '"', '&', '>', '\\|\\|', PATH_TOKEN)],
  ['argv', buildPanePattern(ARGV_EXE, '', '&', '>', '\\|\\|', ARGV_PATH_TOKEN)],
  ['cmd-inline', buildPanePattern('()', '', '&', '>', '\\|\\|', PATH_TOKEN)]
]

const ENCODED_POWERSHELL_PAYLOAD = /-EncodedCommand\s+([A-Za-z0-9+/=]+)$/i

function resolveSafeWindowsCmdExe(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidate = getSystem32ExePath('cmd.exe', env)
  return SAFE_WINDOWS_CMD_EXE_PATH.test(candidate) ? candidate : null
}

/**
 * Wraps a cmd-safe drive-letter `.cmd` path in an inline `cmd.exe /d /v:off /c "if exist ..."`
 * guard so a missing or blocked script exits 0 instead of failing the hook host. Returns null
 * when either the script path or SystemRoot cannot be carried safely unquoted by cmd.exe.
 */
export function buildWindowsGuardedCmdHookCommand(
  scriptPath: string,
  options: { fallbackJsonObject?: boolean; env?: NodeJS.ProcessEnv } = {}
): string | null {
  if (!SAFE_WINDOWS_CMD_FILE_PATH.test(scriptPath)) {
    return null
  }
  const cmdExe = resolveSafeWindowsCmdExe(options.env)
  if (cmdExe === null) {
    return null
  }
  const elseClause = options.fallbackJsonObject ? ' else (echo {})' : ''
  return `${cmdExe} /d /v:off /c "if exist ${scriptPath} (call ${scriptPath} 2>nul || exit /b 0)${elseClause}"`
}

/**
 * Registers a fail-open Windows batch hook command: fast `cmd.exe` existence guard for cmd-safe
 * drive paths, and the encoded PowerShell `Test-Path` launcher for spaced, Unicode, or UNC paths.
 */
export function wrapWindowsGuardedBatchHookCommand(
  scriptPath: string,
  options: { fallbackStdout?: string; stdinMayStayOpen?: boolean; env?: NodeJS.ProcessEnv } = {}
): string {
  return (
    buildWindowsGuardedCmdHookCommand(scriptPath, {
      // cmd.exe /c "..." cannot carry nested double quotes; {} is a valid neutral JSON reply.
      fallbackJsonObject: options.fallbackStdout !== undefined,
      env: options.env
    }) ??
    wrapWindowsHookCommand(
      scriptPath,
      {},
      {
        useProcessPolicyEnvironment: isSafeUnicodeWindowsBatchHookPath(scriptPath),
        fallbackStdout: options.fallbackStdout,
        stdinMayStayOpen: options.stdinMayStayOpen
      }
    )
  )
}

function matchGuardedCmdScriptPath(command: string, pattern: RegExp): string | null {
  const match = command.match(pattern)
  if (!match) {
    return null
  }
  const [, cmdExe, checkPath, callPath] = match
  if (
    !SAFE_WINDOWS_CMD_EXE_PATH.test(cmdExe) ||
    checkPath !== callPath ||
    !SAFE_ORCA_MANAGED_WINDOWS_CMD_PATH.test(checkPath)
  ) {
    return null
  }
  return checkPath
}

const isAllowedNonEmptyJsonFallback = (
  q: WindowsGuardedCmdQuoting,
  p: string,
  fb: string
): boolean =>
  (q === 'quoted' || q === 'cmd-inline') &&
  fb === CURSOR_PROMPT_FALLBACK &&
  p.toLowerCase().endsWith(CURSOR_PROMPT_WRAPPER_SUFFIX)

function matchPaneGuardedCmd(
  command: string,
  pattern: RegExp,
  quoting: WindowsGuardedCmdQuoting
): ParsedWindowsGuardedCmd | null {
  const match = command.match(pattern)
  if (!match) {
    return null
  }
  const [, cmdExe, paneFb, checkPath, callPath, arg, elseFb] = match
  const exeRe =
    quoting === 'shell-neutral' ? SAFE_WINDOWS_CMD_EXE_FORWARD_PATH : SAFE_WINDOWS_CMD_EXE_PATH
  const pathRe =
    quoting === 'argv' ? SAFE_ORCA_MANAGED_WINDOWS_ARGV_PATH : SAFE_ORCA_MANAGED_WINDOWS_CMD_PATH
  const isPrompt = checkPath.toLowerCase().endsWith(CURSOR_PROMPT_WRAPPER_SUFFIX)
  const fbOk =
    paneFb === elseFb &&
    (isPrompt
      ? isAllowedNonEmptyJsonFallback(quoting, checkPath, paneFb ?? '')
      : paneFb === undefined || paneFb === '{}')
  return (quoting === 'cmd-inline' ? cmdExe === '' : exeRe.test(cmdExe)) &&
    fbOk &&
    checkPath === callPath &&
    pathRe.test(checkPath)
    ? { scriptPath: checkPath, args: arg ? [arg] : [], quoting, hasPaneGuard: true }
    : null
}

/** Recovers script path, args, and guard form when the entire command is Orca's guarded cmd wrapper. */
export function parseWindowsGuardedCmdHookCommandDetails(
  command: string
): ParsedWindowsGuardedCmd | null {
  const trimmed = command.trim()
  for (const [quoting, pattern] of PANE_GUARDED_PATTERNS) {
    const parsed = matchPaneGuardedCmd(trimmed, pattern, quoting)
    if (parsed !== null) {
      return parsed
    }
  }
  for (const [quoting, pattern] of [
    ['unquoted', UNQUOTED_GUARDED_CMD_PATTERN],
    ['quoted', GUARDED_CMD_PATTERN]
  ] as const) {
    const path = matchGuardedCmdScriptPath(trimmed, pattern)
    if (path !== null) {
      return { scriptPath: path, args: [], quoting, hasPaneGuard: false }
    }
  }
  return null
}

/** Recovers the guarded script path only when the entire command is Orca's guarded cmd wrapper. */
export function parseWindowsGuardedCmdHookCommand(command: string): string | null {
  return parseWindowsGuardedCmdHookCommandDetails(command)?.scriptPath ?? null
}

function isSafeEncodedPowerShellGuard(command: string): boolean {
  const match = command.match(ENCODED_POWERSHELL_PAYLOAD)
  if (!match) {
    return false
  }
  try {
    const decoded = Buffer.from(match[1], 'base64').toString('utf16le')
    // Legacy encoded launchers drain stdin with ReadToEnd(), which hangs when Antigravity holds stdin open.
    return /Test-Path\s+-LiteralPath/i.test(decoded) && !/ReadToEnd\s*\(/i.test(decoded)
  } catch {
    return false
  }
}

/**
 * True when an already-matched managed Windows command points into Orca's `.orca/agent-hooks`
 * directory and lacks a non-hanging missing-script guard (so startup refresh should repair it
 * even after `~/.orca/agent-hooks` has been removed).
 */
export function shouldRepairOrphanedWindowsHookCommand(command: string): boolean {
  const trimmed = command.trim()
  if (
    parseWindowsGuardedCmdHookCommand(trimmed) !== null ||
    isSafeEncodedPowerShellGuard(trimmed)
  ) {
    return false
  }
  const encodedMatch = trimmed.match(ENCODED_POWERSHELL_PAYLOAD)
  if (encodedMatch) {
    try {
      const decoded = Buffer.from(encodedMatch[1], 'base64').toString('utf16le')
      return /[\\/]\.orca[\\/]agent-hooks[\\/]/i.test(decoded)
    } catch {
      return false
    }
  }
  const unquoted =
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
      ? trimmed.slice(1, -1)
      : trimmed
  return ORCA_AGENT_HOOKS_SEGMENT.test(unquoted)
}
