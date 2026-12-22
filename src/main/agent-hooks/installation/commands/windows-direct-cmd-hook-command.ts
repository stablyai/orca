import { ORCA_SCRUB_SAFE_PANE_ENV } from '../../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { quotePowerShellLiteral } from '../../../../shared/shell/launch/powershell-native-argument'
import {
  buildWindowsHookPowerShellCommand,
  isSafeUnicodeWindowsBatchHookPath,
  WINDOWS_CMD_SAFE_PATH,
  wrapWindowsHookCommand
} from './windows-hook-command'

// UNC paths cannot be started consistently by all Windows hook hosts.
const WINDOWS_DRIVE_LETTER_PATH = /^[A-Za-z]:\\/
const SPACE_OR_NON_ASCII_LETTER = /(?: |(?![A-Za-z])[\p{L}\p{M}])/u
const CMD_PANE_GUARD = `(if not defined ORCA_PANE_KEY if not defined ${ORCA_SCRUB_SAFE_PANE_ENV} exit 0) & `

export type WindowsBatchHookCommandOptions =
  | { shell?: undefined }
  | { shell: 'cmd' }
  | { shell: 'powershell'; fallbackStdout?: string }

function shouldGuardWindowsBatchHookPath(scriptPath: string): boolean {
  return WINDOWS_DRIVE_LETTER_PATH.test(scriptPath) && SPACE_OR_NON_ASCII_LETTER.test(scriptPath)
}

function buildPowerShellBatchHookCommand(scriptPath: string, fallbackStdout?: string): string {
  const fallback =
    fallbackStdout === undefined ? '' : `Write-Output ${quotePowerShellLiteral(fallbackStdout)}; `
  const paneGuard = `if (-not ($env:ORCA_PANE_KEY -or $env:${ORCA_SCRUB_SAFE_PANE_ENV})) { ${fallback}exit 0 }; `
  return `${paneGuard}${buildWindowsHookPowerShellCommand(scriptPath, {}, { fallbackStdout, stdinMayStayOpen: true })}`
}

/** Bare paths avoid guessing which Windows shell the hook host uses. */
export function wrapWindowsDirectCmdHookCommand(scriptPath: string): string | null {
  if (!WINDOWS_CMD_SAFE_PATH.test(scriptPath) || !WINDOWS_DRIVE_LETTER_PATH.test(scriptPath)) {
    return null
  }
  // The script owns failure handling; PowerShell 5.1 cannot parse a shell-level `||`.
  return scriptPath.replaceAll('\\', '/')
}

/** Cmd-safe paths avoid per-event PowerShell startup; other paths use the encoded launcher. */
export function wrapWindowsBatchHookCommand(
  scriptPath: string,
  options: WindowsBatchHookCommandOptions = {}
): string {
  const direct = wrapWindowsDirectCmdHookCommand(scriptPath)
  if (direct !== null) {
    return direct
  }
  // Guarded Unicode .cmd paths skip loading the policy cmdlet (#26382).
  const useProcessPolicyEnvironment = isSafeUnicodeWindowsBatchHookPath(scriptPath)
  if (options.shell && shouldGuardWindowsBatchHookPath(scriptPath)) {
    if (options.shell === 'powershell') {
      return buildPowerShellBatchHookCommand(scriptPath, options.fallbackStdout)
    }
    return `${CMD_PANE_GUARD}${wrapWindowsHookCommand(scriptPath, {}, { useProcessPolicyEnvironment, exitOutsideOrca: true, stdinMayStayOpen: true })}`
  }
  return wrapWindowsHookCommand(scriptPath, {}, { useProcessPolicyEnvironment })
}
