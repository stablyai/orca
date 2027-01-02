import {
  createHostedBrowserAdapters,
  type HostedBrowserBackend
} from '../backend-desktop/backend-hosted-browser'
import { dispatchHostedBridgeCommand } from '../backend-desktop/backend-bridge-commands'
import { isTeamBrowserUseBlocked } from '../browser/browser-team-policy'
import { getLoadedBrowserHub } from '../browser/hub/browser-hub-loader'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { createDesktopBrowserBridgeManager } from '../ipc/browser/desktop-browser-bridge-wiring'
import { disposeDesktopBrowserBridgeControl } from '../runtime/desktop-browser-bridge/desktop-browser-bridge-reconcile'
import { sshTargetBrowserUnroutedReason } from '../runtime/desktop-browser-bridge/desktop-browser-bridge-unrouted-sync'
import { mainWindow } from '../window/app-window-registry'
import { areBackendTeamCapabilitiesKnown } from './backend-team-capabilities'

export async function prepareBackendBrowserBridge(
  backend: HostedBrowserBackend,
  settings: NativeSettingsProjection
) {
  const hosted = await createHostedBrowserAdapters(backend).hostedBridge()
  const noticed = new Set<string>()
  const routed = (targetId: string) =>
    areBackendTeamCapabilitiesKnown() &&
    !sshTargetBrowserUnroutedReason(targetId, settings.getSettings())
  return () => {
    const manager = createDesktopBrowserBridgeManager({
      getMainWindow: mainWindow,
      sockets: {
        ...hosted.deps,
        async listCandidates() {
          if (!areBackendTeamCapabilitiesKnown() || isTeamBrowserUseBlocked()) {
            return []
          }
          const candidates = await hosted.deps.listCandidates()
          if (!areBackendTeamCapabilitiesKnown() || isTeamBrowserUseBlocked()) {
            return []
          }
          return candidates.filter((candidate) => routed(candidate.targetId))
        }
      },
      isRouted: routed,
      resolvePage: (candidate, page, signal) =>
        hosted.query<string>(
          {
            op: 'bridgePage',
            environmentId: candidate.environmentId,
            targetId: candidate.targetId,
            page
          },
          signal
        ),
      dispatch: (method, params) => dispatchHostedBridgeCommand(hosted.query, method, params),
      passSignalToScope: true,
      hostControlDeps: () => ({
        settings: null,
        notice: {
          seen: (targetId) =>
            noticed.has(targetId) ||
            settings.getSettings().desktopBrowserBridgeNoticedTargetIds?.includes(targetId) ===
              true,
          remember: (targetId) => {
            noticed.add(targetId)
            void hosted
              .query({ op: 'bridgeNotice', targetId })
              .catch(() => console.warn('[desktop-browser-bridge] Failed to save host notice'))
          }
        },
        targets: null,
        disallow: (targetId) =>
          hosted.query<boolean>({ op: 'bridgeDisallow', targetId }).catch(() => false),
        endHostActivity: (targetId) =>
          getLoadedBrowserHub()?.browserManager.control.endAgentCommandsFromHost(targetId)
      })
    })
    const offSettings = settings.onSettingsChanged((updates) => {
      if (
        'browserSshWorkspaceRoutingEnabled' in updates ||
        'browserSshWorkspaceRoutingDisabledTargetIds' in updates
      ) {
        manager.reconcile()
      }
    })
    hosted.bind(manager)
    return {
      reconcile: () => manager.reconcile(),
      dispose: () => {
        offSettings()
        disposeDesktopBrowserBridgeControl()
      }
    }
  }
}
