import { ORCA_SCRUB_SAFE_PANE_ENV } from '../../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { quotePowerShellLiteral } from '../../../../shared/shell/launch/powershell-native-argument'
import { getSystem32ExePath } from '../../../windows/windows-command-paths'
import { ORCA_PANE_ENV } from '../scripts/hook-stdin-contract'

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
const HOOK_PROGRESS_SILENCER = "$ProgressPreference='SilentlyContinue'; "

/** Process-scope bypass preserves .ps1 hooks; swallow GPO failures to keep stderr clear for JSON consumers. */
const HOOK_EXECUTION_POLICY_BYPASS =
  'try { Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force -ErrorAction SilentlyContinue } catch {}; '

export type WindowsPowerShellHookOptions = {
  useProcessPolicyEnvironment?: boolean
  /** Exit 0 before execution-policy setup when neither pane variable is defined (null = silent). */
  paneGuardFallback?: string | null
}

/** Exits 0 with the event's neutral stdout before policy, path lookup, or stdin reads outside Orca. */
export function buildWindowsPowerShellPaneGuard(fallbackStdout?: string): string {
  const fallback =
    fallbackStdout === undefined ? '' : `Write-Output ${quotePowerShellLiteral(fallbackStdout)}; `
  return `if (-not ($env:${ORCA_PANE_ENV} -or $env:${ORCA_SCRUB_SAFE_PANE_ENV})) { ${fallback}exit 0 }; `
}

// Encoding prevents cmd.exe and MSYS from rewriting paths and switches.
export function encodeWindowsPowerShellHookCommand(
  command: string,
  options: WindowsPowerShellHookOptions = {}
): string {
  const paneGuard =
    options.paneGuardFallback === undefined
      ? ''
      : buildWindowsPowerShellPaneGuard(options.paneGuardFallback ?? undefined)
  // Process scope uses this variable; Group Policy still takes precedence.
  const policy = options.useProcessPolicyEnvironment
    ? "$env:PSExecutionPolicyPreference='Bypass'; "
    : HOOK_EXECUTION_POLICY_BYPASS
  return Buffer.from(
    `${HOOK_PROGRESS_SILENCER}${paneGuard}${policy}${command}`,
    'utf16le'
  ).toString('base64')
}

export function wrapWindowsPowerShellEncodedCommand(
  command: string,
  options: WindowsPowerShellHookOptions = {}
): string {
  const exe = getWindowsPowerShellExecutablePath()
  const launcher = /\s/.test(exe) ? `"${exe}"` : exe
  return `${launcher} ${WINDOWS_POWERSHELL_HOOK_SWITCHES} -EncodedCommand ${encodeWindowsPowerShellHookCommand(command, options)}`
}
