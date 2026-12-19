import { getSystem32ExePath } from '../../../windows/windows-command-paths'

// Absolute forward-slash paths prevent PATH hijacking and survive cmd.exe and Git Bash.
export function getWindowsSystem32Path(relativePath: string): string {
  return getSystem32ExePath(relativePath).replaceAll('\\', '/')
}

export function getWindowsPowerShellExecutablePath(): string {
  return getWindowsSystem32Path('WindowsPowerShell/v1.0/powershell.exe')
}

/** AV blocks WindowStyle Hidden with EncodedCommand (#16003); omit it and use direct launchers where possible. */
export const WINDOWS_POWERSHELL_HOOK_SWITCHES = '-NoProfile'

// Suppress progress before Set-ExecutionPolicy autoloads modules or CLIXML can corrupt merged JSON output.
export const WINDOWS_POWERSHELL_HOOK_PROGRESS_PREFIX = "$ProgressPreference='SilentlyContinue'; "

/** Process-scope bypass preserves .ps1 hooks; swallow GPO failures to keep stderr clear for JSON consumers. */
export const WINDOWS_POWERSHELL_HOOK_POLICY_BYPASS =
  'try { Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force -ErrorAction SilentlyContinue } catch {}; '

export type WindowsPowerShellHookOptions = { useProcessPolicyEnvironment?: boolean }

// Encoding prevents cmd.exe and MSYS from rewriting paths and switches.
export function encodeWindowsPowerShellHookCommand(
  command: string,
  options: WindowsPowerShellHookOptions = {}
): string {
  // Process scope uses this variable; Group Policy still takes precedence.
  const policy = options.useProcessPolicyEnvironment
    ? "$env:PSExecutionPolicyPreference='Bypass'; "
    : WINDOWS_POWERSHELL_HOOK_POLICY_BYPASS
  return Buffer.from(
    `${WINDOWS_POWERSHELL_HOOK_PROGRESS_PREFIX}${policy}${command}`,
    'utf16le'
  ).toString('base64')
}

const SAFE_LAUNCHER_PATH_CHAR = /^[A-Za-z0-9_.:/\\-]$/u

/** Quotes shell metacharacters in place; the drive-letter head stays unquoted so PowerShell 5.1
 * can invoke the path without a call operator, while cmd.exe and Git Bash keep it one token.
 * A backtick has no quoting form shared by cmd.exe, Git Bash and PowerShell; use the PATH name
 * for that non-default SystemRoot instead of emitting a command one of the hosts cannot parse. */
export function quoteWindowsPowerShellLauncherPath(exe: string): string {
  if (exe.includes('`')) {
    return 'powershell.exe'
  }
  let quoted = ''
  for (const char of exe) {
    quoted += SAFE_LAUNCHER_PATH_CHAR.test(char) ? char : `"${char}"`
  }
  return quoted
}

export function wrapWindowsPowerShellEncodedCommand(
  command: string,
  options: WindowsPowerShellHookOptions = {}
): string {
  const launcher = quoteWindowsPowerShellLauncherPath(getWindowsPowerShellExecutablePath())
  return `${launcher} ${WINDOWS_POWERSHELL_HOOK_SWITCHES} -EncodedCommand ${encodeWindowsPowerShellHookCommand(command, options)}`
}
