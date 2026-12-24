import { installDesktopHoldQuit } from '../../window/desktop-hold-quit'
import { isFullTrustWindowSender, senderIs } from '../../window/app-window-registry'
import { mainProcessState as state } from '../main-process-state'
import { quitFromUserCommand } from './main-window-actions'
import { rebuildAppMenu } from '../../menu/register-app-menu'
import { isHoldQuitEnabled } from '../../../shared/mac-hold-quit'
export function registerHoldQuit(
  settingsSource: Parameters<typeof installDesktopHoldQuit>[0]['settings']
) {
  installDesktopHoldQuit({
    settings: settingsSource,
    isActivityOwner: isFullTrustWindowSender,
    isLocalWorkActive: () => (state.agentAwakeService?.getWorkingAgentCount() ?? 0) > 0,
    getKeybindings: () => state.core.keybindings?.getOverrides(),
    isUIRenderer: (sender) =>
      isFullTrustWindowSender(sender) || senderIs(sender, 'dashboard') || senderIs(sender, 'space'),
    quit: quitFromUserCommand,
    rebuildMenu: rebuildAppMenu
  })
  return {
    holdQuitShortcut: {
      isEnabled: () =>
        process.platform === 'darwin' &&
        isHoldQuitEnabled(settingsSource.getSettings().holdQuitWhileAgentsWork),
      quit: quitFromUserCommand
    }
  }
}
