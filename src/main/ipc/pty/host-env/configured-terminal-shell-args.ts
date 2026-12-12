import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { isWslShellName } from '../../../../shared/shell/launch/local-windows-terminal-runtime'
import { isWindowsCustomShellPath } from '../../../../shared/shell/launch/terminal-default-shell'

export function resolveConfiguredLocalTerminalShell(params: {
  requestedShellOverride: string | undefined
  hostShellOverride: string | undefined
  launchCommand: string | undefined
  isInteractive: boolean
  usesWsl: boolean
  settings: GlobalSettings | undefined
}): { shellOverride?: string; terminalShellArgs: string[] } | undefined {
  const {
    requestedShellOverride,
    hostShellOverride,
    launchCommand,
    isInteractive,
    usesWsl,
    settings
  } = params
  const shell = settings?.terminalDefaultShell?.trim()
  if (!settings || !shell || requestedShellOverride || launchCommand) {
    return undefined
  }
  if (process.platform !== 'win32') {
    return settings.terminalDefaultShellArgs === undefined
      ? undefined
      : { terminalShellArgs: [...settings.terminalDefaultShellArgs] }
  }
  if (
    settings.terminalWindowsUseCustomShell !== true ||
    !isInteractive ||
    usesWsl ||
    isWslShellName(hostShellOverride) ||
    !isWindowsCustomShellPath(shell)
  ) {
    return undefined
  }
  return { shellOverride: shell, terminalShellArgs: [...(settings.terminalDefaultShellArgs ?? [])] }
}
