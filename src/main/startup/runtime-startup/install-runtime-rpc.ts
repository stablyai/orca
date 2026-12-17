import { app } from 'electron'
import { DesktopRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc-desktop'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { resolveServePinnedBindHost } from '../serve-launch/serve-pinned-bind-host'
import { isOrcadSidecarLaunch } from '../../window/activation/foreground-activation-policy'
import { registerLazyMobileHandlers } from '../../ipc/register-lazy-mobile-handlers'
import { createRuntimeEnvironmentMobileRelayHosts } from '../../ipc/runtime-environments/mobile-relay/runtime-environment-mobile-relay-hosts'
import { getDesktopRelayStatus } from '../cloud-startup/main-process-relay-status'
import type { ServeOptions } from '../serve-launch/serve-options'
import { mainProcessState as state } from '../main-process-state'
import { mainWindowWebContents } from '../../window/app-window-registry'
import { sendToAllFullWindows, sendToMainWindow } from '../../window/app-window-routing'

type RuntimeService = NonNullable<typeof state.core.runtime>

/** Construct the runtime RPC server with serve-specific bind and port exposure settings. */
export function installRuntimeRpc(
  runtime: RuntimeService,
  serveOptions: ServeOptions | null,
  paths: { userDataPath: string; webClientRoot: string | undefined }
): DesktopRuntimeRpcServer {
  // Use OS-assigned ports for concurrent E2E Electron instances to avoid EADDRINUSE.
  const isE2E = Boolean(process.env.ORCA_E2E_USER_DATA_DIR)
  const requestedE2EWsPort = process.env.ORCA_E2E_RUNTIME_WS_PORT
  const e2eWsPort = requestedE2EWsPort === undefined ? 0 : Number(requestedE2EWsPort)
  if (isE2E && (!Number.isInteger(e2eWsPort) || e2eWsPort < 0 || e2eWsPort > 65_535)) {
    throw new Error(`Invalid ORCA_E2E_RUNTIME_WS_PORT value: ${requestedE2EWsPort}`)
  }
  // STA-1511: separate dev port from packaged Orca so pairing/repro URLs do not fall back unpredictably.
  const devWsPort = !app.isPackaged && !isE2E ? 6769 : undefined
  const pinnedBindHost = resolveServePinnedBindHost({
    orcadSidecar: isOrcadSidecarLaunch(),
    serveOptions
  })
  const installRemoteHooks = state.core.installRemoteManagedAgentHooks
  const runtimeRpc = new DesktopRuntimeRpcServer(
    {
      runtime,
      // Pairing must use pre-setName canonical userData or restarts can lose devices.
      userDataPath: paths.userDataPath,
      enableWebSocket: true,
      // STA-2370: desktop stays loopback until pairing; serve explicitly opts into remote access and E2E needs harness-wide bind.
      exposeNetworkByDefault: Boolean(serveOptions) || isE2E,
      onRemoteRuntimeClientReady: installRemoteHooks && {
        notify: installRemoteHooks,
        // A default serve link is also used by local browsers. A configured address can front a tunnel.
        includeForwardedPairings: serveOptions === null || Boolean(serveOptions.pairingAddress)
      },
      ...(pinnedBindHost !== undefined ? { pinnedBindHost } : {}),
      ...(serveOptions
        ? {
            serveNetworkSources: {
              allowPublic: serveOptions.allowPublic,
              refusePublic: serveOptions.refusePublic,
              pairingAddress: serveOptions.pairingAddress
            }
          }
        : {}),
      ...(isE2E ? { wsPort: e2eWsPort } : {}),
      ...(devWsPort !== undefined ? { wsPort: devWsPort } : {}),
      ...(serveOptions?.wsPort !== undefined
        ? {
            wsPort: serveOptions.wsPort,
            // Explicit serve --port replaces stale fallback (#8535); defaults retain fallback-first pairing stability.
            preferPinnedWsPort: true,
            requirePinnedWsPort: true
          }
        : {}),
      webClientRoot: paths.webClientRoot
    },
    createRuntimeEnvironmentMobileRelayHosts(() => state.nativeSettings ?? state.store),
    (server) => configurePairing(server, serveOptions)
  )
  state.core.runtimeRpc = runtimeRpc
  registerLazyMobileHandlers(runtimeRpc, {
    getRelayStatus: getDesktopRelayStatus,
    consumePendingUnpairedDeviceAuthFailure: (webContentsId) => {
      if (
        mainWindowWebContents()?.id !== webContentsId ||
        !state.core.pendingUnpairedDeviceAuthFailure
      ) {
        return false
      }
      state.core.pendingUnpairedDeviceAuthFailure = false
      return true
    },
    consumePendingPairingNotifications: (webContentsId) => {
      if (
        mainWindowWebContents()?.id !== webContentsId ||
        state.core.pendingDesktopPairingNotifications.length === 0
      ) {
        return []
      }
      return state.core.pendingDesktopPairingNotifications.splice(0)
    }
  })
  return runtimeRpc
}

function configurePairing(
  runtimeRpc: OrcaRuntimeRpcServer,
  serveOptions: ServeOptions | null
): void {
  // Pairing and revocation complete in main with no renderer call, so push them to open lists.
  runtimeRpc.setOnPairedDevicesChanged(() => {
    sendToAllFullWindows('mobile:devicesChanged')
  })
  // Surface CLI-minted pairing offers and first-time device connections on desktop.
  if (!serveOptions) {
    runtimeRpc.setOnDesktopPairingNotification((notification) => {
      const queue = state.core.pendingDesktopPairingNotifications
      const existingIndex = queue.findIndex((item) => item.deviceId === notification.deviceId)
      if (existingIndex !== -1) {
        queue.splice(existingIndex, 1)
      }
      queue.push(notification)
      if (queue.length > 8) {
        queue.splice(0, queue.length - 8)
      }
      sendToMainWindow('mobile:pairingNotification')
    })
  }
  // Repeated direct-auth failures need a re-pairing explanation rather than silent nonconnection.
  runtimeRpc.setOnUnpairedDeviceAuthFailure(() => {
    // Retain the one-shot across the runtime-start/renderer-mount race.
    state.core.pendingUnpairedDeviceAuthFailure = true
    sendToMainWindow('mobile:unpairedDeviceAuthFailure')
  })
}
