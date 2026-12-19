import { nativeTheme } from 'electron'
import { translateMain } from '../i18n/main-i18n'
import type { RuntimeDesktopHostPorts } from '../backend/runtime-desktop-host-ports'

export type ElectronRuntimeDesktopHostOptions = Pick<
  Required<RuntimeDesktopHostPorts>,
  'getDesktopWindowStatus' | 'sendTerminalSideEffects' | 'attachBrowserHost' | 'headlessServer'
>

/** In-process Electron implementation of the desktop host ports consumed by shared runtime construction. */
export function createElectronRuntimeDesktopHostPorts(
  options: ElectronRuntimeDesktopHostOptions
): RuntimeDesktopHostPorts {
  return {
    getSetupTerminalTitle: () => translateMain('worktree.setupTerminalTitle', 'Setup'),
    confirmBotSwitch: async (request) => {
      const { confirmBotSwitch } = await import('./confirm-bot-switch')
      return confirmBotSwitch(request)
    },
    getDesktopWindowStatus: options.getDesktopWindowStatus,
    sendTerminalSideEffects: options.sendTerminalSideEffects,
    attachBrowserHost: options.attachBrowserHost,
    headlessServer: options.headlessServer,
    systemAppearance: {
      prefersDark: () => nativeTheme.shouldUseDarkColors,
      onUpdated: (changed) => {
        nativeTheme.on('updated', changed)
        return () => {
          nativeTheme.off('updated', changed)
        }
      }
    }
  }
}
