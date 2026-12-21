import { ORCA_SCRUB_SAFE_PANE_ENV } from '../../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { getSystem32ExePath } from '../../../windows/windows-command-paths'
import { buildWindowsCmdPaneGuardCondition } from '../scripts/hook-stdin-contract'
import { isSafeUnicodeWindowsBatchHookPath, wrapWindowsHookCommand } from './windows-hook-command'

// Strict ASCII drive-letter file path with no spaces, quotes, wildcards, double backslashes,
// trailing slashes, extra colons, or cmd.exe/PowerShell metacharacters.
const SAFE_WINDOWS_CMD_FILE_PATH = /^[A-Za-z]:\\(?:[A-Za-z0-9_.~-]+\\)*[A-Za-z0-9_.~-]+$/
const SAFE_WINDOWS_CMD_EXE_PATH = /^[A-Za-z]:\\(?:[A-Za-z0-9_.~-]+\\)*System32\\cmd\.exe$/i
const SAFE_WINDOWS_CMD_EXE_FORWARD_PATH = /^[A-Za-z]:\/(?:[A-Za-z0-9_.~-]+\/)*System32\/cmd\.exe$/i
const SAFE_ORCA_MANAGED_WINDOWS_CMD_PATH =
  /^[A-Za-z]:\\(?:[A-Za-z0-9_.~-]+\\)*\.orca\\agent-hooks\\[A-Za-z0-9_.~-]+$/i
const SAFE_WINDOWS_CMD_ARG = /^[A-Za-z0-9_.-]+$/
const ORCA_AGENT_HOOKS_SEGMENT = /(?:^|[\\/])\.orca[\\/]agent-hooks[\\/][^\\/\s"']+$/i

const PANE_CHECK_SOURCE = buildWindowsCmdPaneGuardCondition({ acceptScrubSafeAlias: true })
const PATH_TOKEN = '([^\\s;&|<>\\r\\n"\'()^%!]+)'
const OPT_ARG_TOKEN = '(?:\\s+([A-Za-z0-9_.-]+))?'

const UNQUOTED_PANE_GUARDED_CMD_PATTERN = new RegExp(
  `^([^\\s;&|<>\\r\\n"']+)\\s+/d\\s+/v:off\\s+/c\\s+\\(${PANE_CHECK_SOURCE} (exit 0|\\(echo \\{\\}\\^& exit 0\\))\\) \\^& if exist ${PATH_TOKEN} \\(call ${PATH_TOKEN}${OPT_ARG_TOKEN} 2\\^>nul \\^\\|\\^\\| exit /b 0\\)( else \\(echo \\{\\}\\))?$`,
  'i'
)
const QUOTED_PANE_GUARDED_CMD_PATTERN = new RegExp(
  `^([^\\s;&|<>\\r\\n"']+)\\s+/d\\s+/v:off\\s+/c\\s+"\\(${PANE_CHECK_SOURCE} (exit 0|\\(echo \\{\\}& exit 0\\))\\) & if exist ${PATH_TOKEN} \\(call ${PATH_TOKEN}${OPT_ARG_TOKEN} 2>nul \\|\\| exit /b 0\\)( else \\(echo \\{\\}\\))?"$`,
  'i'
)
const ARGV_PANE_GUARDED_CMD_PATTERN = new RegExp(
  `^([^\\s;&|<>\\r\\n"']+)\\s+/d\\s+/v:off\\s+/c\\s+'\\(${PANE_CHECK_SOURCE} (exit 0|\\(echo \\{\\}& exit 0\\))\\) & if exist ${PATH_TOKEN} \\(call ${PATH_TOKEN}${OPT_ARG_TOKEN} 2>nul \\|\\| exit /b 0\\)( else \\(echo \\{\\}\\))?'$`,
  'i'
)
// Pre-pane caret form (#65488) and quoted form (#56312): stay Orca-owned, always repaired.
const LEGACY_CARET_GUARDED_CMD_PATTERN =
  /^([^\s;&|<>\r\n"']+)\s+\/d\s+\/v:off\s+\/c\s+if exist ([^\s;&|<>\r\n"'()^%!]+) \(call ([^\s;&|<>\r\n"'()^%!]+) 2\^>nul \^\|\^\| exit \/b 0\)(?: else \(echo \{\}\))?$/i
const LEGACY_QUOTED_GUARDED_CMD_PATTERN =
  /^([^\s;&|<>\r\n"']+)\s+\/d\s+\/v:off\s+\/c\s+"if exist ([^\s;&|<>\r\n"'()^%!]+) \(call ([^\s;&|<>\r\n"'()^%!]+) 2>nul \|\| exit \/b 0\)(?: else \(echo \{\}\))?"$/i

const ENCODED_POWERSHELL_PAYLOAD = /-EncodedCommand\s+([A-Za-z0-9+/=]+)$/i

export type WindowsGuardedCmdQuoting = 'unquoted' | 'quoted' | 'argv'

export type ParsedWindowsGuardedCmd = {
  scriptPath: string
  args: string[]
  quoting: WindowsGuardedCmdQuoting
  hasPaneGuard: boolean
  hasFallback: boolean
}

function resolveSafeWindowsCmdExe(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidate = getSystem32ExePath('cmd.exe', env)
  return SAFE_WINDOWS_CMD_EXE_PATH.test(candidate) ? candidate : null
}

function resolveCmdFallbackLiteral(options: {
  fallbackStdout?: string
  fallbackJsonObject?: boolean
  allowJsonObjectFallback?: boolean
}): string | null | undefined {
  if (options.fallbackStdout !== undefined) {
    if (options.fallbackStdout === '{}' || options.allowJsonObjectFallback) {
      return '{}'
    }
    // Non-`{}` replies (e.g. `{"continue":true}`) hold quotes that break cmd/PowerShell parsing.
    return null
  }
  return options.fallbackJsonObject ? '{}' : undefined
}

/**
 * Wraps a cmd-safe drive-letter `.cmd`/`.exe` path in a System32 `cmd.exe /d /v:off /c` guard that
 * tests `ORCA_PANE_KEY` / `ORCA_AGENT_PANE` before touching the target, exiting 0 with the exact
 * neutral reply outside Orca or when the target is missing.
 *
 * - `'unquoted'` (default): zero double quotes, caret-escaped for outer `cmd.exe` hosts including
 *   Go `exec.Command("cmd", "/c", command)` (which escapes embedded `"` to `\"`).
 * - `'quoted'`: double-quoted `/c "..."` for PowerShell 5.1/7 and `cmd /s /c` hosts.
 * - `'argv'`: forward-slash `cmd.exe` + single-quoted `/c '...'` for shlex argv-tokenizing hosts.
 */
export function buildWindowsGuardedCmdHookCommand(
  scriptPath: string,
  options: {
    args?: readonly string[]
    fallbackStdout?: string
    fallbackJsonObject?: boolean
    allowJsonObjectFallback?: boolean
    quoting?: WindowsGuardedCmdQuoting
    env?: NodeJS.ProcessEnv
  } = {}
): string | null {
  if (!SAFE_WINDOWS_CMD_FILE_PATH.test(scriptPath)) {
    return null
  }
  const args = options.args ?? []
  if (args.length > 1 || args.some((arg) => !SAFE_WINDOWS_CMD_ARG.test(arg))) {
    return null
  }
  const cmdFallback = resolveCmdFallbackLiteral(options)
  if (cmdFallback === null) {
    return null
  }
  const cmdExe = resolveSafeWindowsCmdExe(options.env)
  if (cmdExe === null) {
    return null
  }
  const quoting = options.quoting ?? 'unquoted'
  const callTarget = args.length > 0 ? `${scriptPath} ${args.join(' ')}` : scriptPath
  const elseClause = cmdFallback ? ` else (echo ${cmdFallback})` : ''
  if (quoting === 'unquoted') {
    const paneExit = cmdFallback ? `(echo ${cmdFallback}^& exit 0)` : 'exit 0'
    return `${cmdExe} /d /v:off /c (${PANE_CHECK_SOURCE} ${paneExit}) ^& if exist ${scriptPath} (call ${callTarget} 2^>nul ^|^| exit /b 0)${elseClause}`
  }
  const paneExit = cmdFallback ? `(echo ${cmdFallback}& exit 0)` : 'exit 0'
  const inner = `(${PANE_CHECK_SOURCE} ${paneExit}) & if exist ${scriptPath} (call ${callTarget} 2>nul || exit /b 0)${elseClause}`
  if (quoting === 'argv') {
    return `${cmdExe.replaceAll('\\', '/')} /d /v:off /c '${inner}'`
  }
  return `${cmdExe} /d /v:off /c "${inner}"`
}

/**
 * Registers a fail-open, pane-guarded Windows hook command: fast `cmd.exe` guard for cmd-safe
 * drive paths, and the encoded PowerShell pane-first launcher for spaced, Unicode, UNC, quoted-JSON,
 * or Git Bash-compatible callers.
 */
export function wrapWindowsGuardedBatchHookCommand(
  scriptPath: string,
  options: {
    args?: readonly string[]
    hookEnv?: Record<string, string>
    fallbackStdout?: string
    allowJsonObjectFallback?: boolean
    stdinMayStayOpen?: boolean
    quoting?: WindowsGuardedCmdQuoting | 'encoded-only'
    utf8?: boolean
    env?: NodeJS.ProcessEnv
  } = {}
): string {
  const cmdCommand =
    options.quoting === 'encoded-only'
      ? null
      : buildWindowsGuardedCmdHookCommand(scriptPath, {
          args: options.args,
          fallbackStdout: options.fallbackStdout,
          allowJsonObjectFallback: options.allowJsonObjectFallback,
          quoting: options.quoting,
          env: options.env
        })
  return (
    cmdCommand ??
    wrapWindowsHookCommand(scriptPath, options.hookEnv ?? {}, {
      args: options.args,
      useProcessPolicyEnvironment:
        /\.exe$/i.test(scriptPath) || isSafeUnicodeWindowsBatchHookPath(scriptPath),
      fallbackStdout: options.fallbackStdout,
      stdinMayStayOpen: options.stdinMayStayOpen,
      utf8: options.utf8
    })
  )
}

function matchPaneGuardedCmd(
  command: string,
  pattern: RegExp,
  quoting: WindowsGuardedCmdQuoting
): ParsedWindowsGuardedCmd | null {
  const match = command.match(pattern)
  if (!match) {
    return null
  }
  const [, cmdExe, paneExit, checkPath, callPath, arg, elseClause] = match
  const exeValid =
    quoting === 'argv'
      ? SAFE_WINDOWS_CMD_EXE_FORWARD_PATH.test(cmdExe)
      : SAFE_WINDOWS_CMD_EXE_PATH.test(cmdExe)
  const paneHasFallback = !/^exit 0$/i.test(paneExit)
  const elseHasFallback = elseClause !== undefined
  if (
    !exeValid ||
    paneHasFallback !== elseHasFallback ||
    checkPath !== callPath ||
    !SAFE_ORCA_MANAGED_WINDOWS_CMD_PATH.test(checkPath)
  ) {
    return null
  }
  return {
    scriptPath: checkPath,
    args: arg ? [arg] : [],
    quoting,
    hasPaneGuard: true,
    hasFallback: elseHasFallback
  }
}

function matchLegacyGuardedCmd(
  command: string,
  pattern: RegExp,
  quoting: WindowsGuardedCmdQuoting
): ParsedWindowsGuardedCmd | null {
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
  return {
    scriptPath: checkPath,
    args: [],
    quoting,
    hasPaneGuard: false,
    hasFallback: /else \(echo \{\}\)"?$/i.test(command)
  }
}

/** Recovers script path, args, and guard form when the entire command is Orca's guarded cmd wrapper. */
export function parseWindowsGuardedCmdHookCommandDetails(
  command: string
): ParsedWindowsGuardedCmd | null {
  const trimmed = command.trim()
  return (
    matchPaneGuardedCmd(trimmed, UNQUOTED_PANE_GUARDED_CMD_PATTERN, 'unquoted') ??
    matchPaneGuardedCmd(trimmed, QUOTED_PANE_GUARDED_CMD_PATTERN, 'quoted') ??
    matchPaneGuardedCmd(trimmed, ARGV_PANE_GUARDED_CMD_PATTERN, 'argv') ??
    matchLegacyGuardedCmd(trimmed, LEGACY_CARET_GUARDED_CMD_PATTERN, 'unquoted') ??
    matchLegacyGuardedCmd(trimmed, LEGACY_QUOTED_GUARDED_CMD_PATTERN, 'quoted')
  )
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
    // Current encoded guards check pane identity before Test-Path and never block on ReadToEnd().
    return (
      new RegExp(`\\$env:ORCA_PANE_KEY\\s+-or\\s+\\$env:${ORCA_SCRUB_SAFE_PANE_ENV}`, 'i').test(
        decoded
      ) &&
      /Test-Path\s+-LiteralPath/i.test(decoded) &&
      !/ReadToEnd\s*\(/i.test(decoded)
    )
  } catch {
    return false
  }
}

/**
 * True when an already-matched managed Windows command points into Orca's `.orca/agent-hooks`
 * directory and lacks the current pane-and-target guard that agy can launch (so startup refresh
 * repairs it even after `~/.orca/agent-hooks` has been removed).
 */
export function shouldRepairOrphanedWindowsHookCommand(command: string): boolean {
  const trimmed = command.trim()
  const parsed = parseWindowsGuardedCmdHookCommandDetails(trimmed)
  if (parsed !== null) {
    return !(parsed.hasPaneGuard && parsed.quoting === 'unquoted')
  }
  if (isSafeEncodedPowerShellGuard(trimmed)) {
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
