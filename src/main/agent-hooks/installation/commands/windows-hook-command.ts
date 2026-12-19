import { quotePowerShellLiteral } from '../../../../shared/shell/launch/powershell-native-argument'
import { WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD } from '../scripts/hook-stdin-contract'
import {
  buildWindowsPowerShellPaneGuard,
  wrapWindowsPowerShellEncodedCommand,
  type WindowsPowerShellHookOptions
} from './windows-powershell-hook-launcher'

export type WindowsHookPowerShellOptions = {
  args?: readonly string[]
  fallbackStdout?: string
  stdinMayStayOpen?: boolean
  utf8?: boolean
  includePaneGuard?: boolean
}

export function wrapWindowsHookCommand(
  scriptPath: string,
  env: Record<string, string> = {},
  options: WindowsPowerShellHookOptions & WindowsHookPowerShellOptions = {}
): string {
  return wrapWindowsPowerShellEncodedCommand(
    buildWindowsHookPowerShellCommand(scriptPath, env, { ...options, includePaneGuard: false }),
    {
      ...options,
      paneGuardFallback:
        options.paneGuardFallback !== undefined
          ? options.paneGuardFallback
          : (options.fallbackStdout ?? null)
    }
  )
}

export function buildWindowsHookPowerShellCommand(
  scriptPath: string,
  env: Record<string, string> = {},
  // Match POSIX fallback answers so missing-script gate events cannot default to denial.
  options: WindowsHookPowerShellOptions = {}
): string {
  const quoted = quotePowerShellLiteral(scriptPath)
  const paneGuard =
    options.includePaneGuard === false
      ? ''
      : buildWindowsPowerShellPaneGuard(options.fallbackStdout)
  const utf8Prefix = options.utf8
    ? '[Console]::InputEncoding = New-Object System.Text.UTF8Encoding; $OutputEncoding = [Console]::InputEncoding; '
    : ''
  const envPrefix = Object.entries(env)
    .map(([key, value]) => `$env:${key} = ${quotePowerShellLiteral(value)}; `)
    .join('')
  const argsSuffix = (options.args ?? []).map((arg) => ` ${quotePowerShellLiteral(arg)}`).join('')
  const fallback =
    options.fallbackStdout === undefined
      ? ''
      : `Write-Output ${quotePowerShellLiteral(options.fallbackStdout)}; `
  // Hosts that hold stdin open (e.g. Antigravity) would hang on ReadToEnd when a script is missing.
  const missingTail = options.stdinMayStayOpen
    ? 'exit 0'
    : `${WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD}; [Console]::In.ReadToEnd() | Out-Null; exit 0`
  // Check pane before path lookup or stdin drain, then answer missing targets cleanly.
  return `${paneGuard}${utf8Prefix}${envPrefix}if (Test-Path -LiteralPath ${quoted} -PathType Leaf) { & ${quoted}${argsSuffix}; exit $LASTEXITCODE }; ${fallback}${missingTail}`
}

export const WINDOWS_CMD_SAFE_PATH = /^[A-Za-z0-9_.:\\~-]+$/

export function isSafeUnicodeWindowsBatchHookPath(scriptPath: string): boolean {
  return (
    !WINDOWS_CMD_SAFE_PATH.test(scriptPath) && /^[\p{L}\p{N}\p{M}_.:\\~-]+\.cmd$/iu.test(scriptPath)
  )
}
