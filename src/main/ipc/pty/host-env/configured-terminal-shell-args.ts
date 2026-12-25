import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { isWslShellName } from '../../../../shared/shell/launch/local-windows-terminal-runtime'
import { isWindowsCustomShellPath } from '../../../../shared/shell/launch/terminal-default-shell'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'

export function applyConfiguredLocalTerminalShell(
  spawnOptions: Pick<PtySpawnOptions, 'shellOverride' | 'terminalShellArgs'>,
  params: {
    requestedShellOverride: string | undefined
    hostShellOverride: string | undefined
    launchCommand: string | undefined
    isInteractive: boolean
    usesWsl: boolean
    settings: GlobalSettings | undefined
  }
): void {
  const { hostShellOverride, settings } = params
  if (hostShellOverride !== undefined) {
    spawnOptions.shellOverride = hostShellOverride
  }
  const shell = settings?.terminalDefaultShell?.trim()
  if (!settings || !shell || params.requestedShellOverride || params.launchCommand) {
    return
  }
  if (process.platform !== 'win32') {
    if (settings.terminalDefaultShellArgs !== undefined) {
      spawnOptions.terminalShellArgs = [...settings.terminalDefaultShellArgs]
    }
    return
  }
  if (
    settings.terminalWindowsUseCustomShell !== true ||
    !params.isInteractive ||
    params.usesWsl ||
    isWslShellName(hostShellOverride) ||
    !isWindowsCustomShellPath(shell)
  ) {
    return
  }
  spawnOptions.shellOverride = shell
  spawnOptions.terminalShellArgs = [...(settings.terminalDefaultShellArgs ?? [])]
}
