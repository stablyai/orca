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
  /^([^\s;&|<>\r\n"']+)\s+\/d\s+\/v:off\s+\/c\s+if exist ([^\s;&|<>\r\n"'()^%!]+) \(call ([^\s;&|<>\r\n"'()^%!]+) 2\^>nul \^\|\^\| exit \/b 0\)(?: else \(echo \{\}\))?$/i
// Quoted form from #56312: still Orca-owned, but always repaired (see the builder below).
const LEGACY_QUOTED_GUARDED_CMD_PATTERN =
  /^([^\s;&|<>\r\n"']+)\s+\/d\s+\/v:off\s+\/c\s+"if exist ([^\s;&|<>\r\n"'()^%!]+) \(call ([^\s;&|<>\r\n"'()^%!]+) 2>nul \|\| exit \/b 0\)(?: else \(echo \{\}\))?"$/i

const ENCODED_POWERSHELL_PAYLOAD = /-EncodedCommand\s+([A-Za-z0-9+/=]+)$/i

function resolveSafeWindowsCmdExe(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidate = getSystem32ExePath('cmd.exe', env)
  return SAFE_WINDOWS_CMD_EXE_PATH.test(candidate) ? candidate : null
}

/**
 * Wraps a cmd-safe drive-letter `.cmd` path in an inline `cmd.exe /d /v:off /c if exist ...`
 * guard so a missing or blocked script exits 0 instead of failing the hook host. Returns null
 * when either the script path or SystemRoot cannot be carried safely unquoted by cmd.exe.
 *
 * agy runs the command through an outer `cmd /s /c "..."` (hooks) or Go
 * `exec.Command("cmd", "/c", command)` (statusline, and hooks before agy 1.5.8), which escapes
 * embedded `"` as `\"` that cmd.exe then runs as a command name. So the guard carries no quotes;
 * carets keep `>` and `||` for the inner cmd.exe instead of the outer one.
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
  return `${cmdExe} /d /v:off /c if exist ${scriptPath} (call ${scriptPath} 2^>nul ^|^| exit /b 0)${elseClause}`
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
      // The guard cannot carry double quotes; {} is a valid neutral JSON reply.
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

/** Recovers the guarded script path only when the entire command is Orca's guarded cmd wrapper. */
export function parseWindowsGuardedCmdHookCommand(command: string): string | null {
  const trimmed = command.trim()
  return (
    matchGuardedCmdScriptPath(trimmed, GUARDED_CMD_PATTERN) ??
    matchGuardedCmdScriptPath(trimmed, LEGACY_QUOTED_GUARDED_CMD_PATTERN)
  )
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
 * directory and lacks a non-hanging missing-script guard that agy can launch (so startup refresh
 * should repair it even after `~/.orca/agent-hooks` has been removed).
 */
export function shouldRepairOrphanedWindowsHookCommand(command: string): boolean {
  const trimmed = command.trim()
  if (matchGuardedCmdScriptPath(trimmed, LEGACY_QUOTED_GUARDED_CMD_PATTERN) !== null) {
    return true
  }
  if (
    matchGuardedCmdScriptPath(trimmed, GUARDED_CMD_PATTERN) !== null ||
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
