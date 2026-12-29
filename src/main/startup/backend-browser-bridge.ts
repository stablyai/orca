import { isTeamBrowserUseBlocked } from '../browser/browser-team-policy'
import { disposeDesktopBrowserBridgeControl } from '../runtime/desktop-browser-bridge/desktop-browser-bridge-reconcile'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { hostedBridge, queryHostedBridge } from '../backend-desktop/backend-hosted-browser-control'
import { dispatchHostedBridgeCommand } from '../backend-desktop/backend-bridge-commands'
import { getLoadedBrowserHub } from '../browser/hub/browser-hub-loader'
import { installDesktopBrowserBridge } from '../ipc/browser/desktop-browser-bridge-wiring'
import { sshTargetBrowserUnroutedReason } from '../runtime/desktop-browser-bridge/desktop-browser-bridge-unrouted-sync'
import { mainWindow } from '../window/app-window-registry'
import { areBackendTeamCapabilitiesKnown } from './backend-team-capabilities'

export async function prepareBackendBrowserBridge(settings: NativeSettingsProjection) {
  const hosted = await hostedBridge.create()
  const noticed = new Set<string>()
  const routed = (targetId: string) =>
    areBackendTeamCapabilitiesKnown() &&
    !sshTargetBrowserUnroutedReason(targetId, settings.getSettings())
  return () => {
    const manager = installDesktopBrowserBridge({
      getMainWindow: mainWindow,
      sockets: {
        ...hosted.deps,
        async listCandidates() {
          const candidates = await hosted.deps.listCandidates()
          if (!areBackendTeamCapabilitiesKnown() || isTeamBrowserUseBlocked()) {
            return []
          }
          return candidates
        }
      },
      isRouted: routed,
      resolvePage: (page) => queryHostedBridge<string>({ op: 'bridgePage', page }),
      dispatch: dispatchHostedBridgeCommand,
      hostControlDeps: () => ({
        settings: null,
        notice: {
          seen: (targetId) =>
            noticed.has(targetId) ||
            settings.getSettings().desktopBrowserBridgeNoticedTargetIds?.includes(targetId) ===
              true,
          remember: (targetId) => {
            noticed.add(targetId)
            void queryHostedBridge({ op: 'bridgeNotice', targetId }).catch(() =>
              console.warn('[desktop-browser-bridge] Failed to save host notice')
            )
          }
        },
        targets: null,
        disallow: (targetId) => queryHostedBridge<boolean>({ op: 'bridgeDisallow', targetId }),
        endHostActivity: (targetId) =>
          getLoadedBrowserHub()?.browserManager.control.endAgentCommandsFromHost(targetId)
      })
    })
    hosted.bind(manager)
    return { reconcile: () => manager.reconcile(), dispose: disposeDesktopBrowserBridgeControl }
  }
}
