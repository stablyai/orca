import { registerPairedRuntimeBrowserNextTabPlacement } from '../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import {
  openServerSubscription,
  serverSubscriptionDependencies
} from './subscriptions/runtime-environment-subscription-handlers'
import { serverSubscriptionControls } from './subscriptions/runtime-environment-binary-payload'
import type {
  RuntimeEnvironmentSubscribeArgs,
  RuntimeEnvironmentSubscriptionHandlerDependencies
} from '../../runtime/environments/subscriptions/runtime-environment-subscription-setup'
import { electronDocumentEndpoint } from '../../backend-desktop/electron-document-endpoint'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import { isHostWindowDocument } from './host-window-document'
import { ipcMain } from 'electron'
import { getRuntimeEnvironmentRegistryRoot } from '../../runtime/environments/catalog/runtime-environment-registry-root'
import type { Store } from '../../persistence/loading-store/store'
import { registerSavedServerCalls } from './connectivity/runtime-environment-connectivity-handlers'
import { resetSharedControlSupport } from '../../runtime/environments/connections/runtime-environment-shared-control-support'
import { RUNTIME_ENVIRONMENT_HANDLER_CHANNELS } from './runtime-environment-handler-channels'
import { publishRuntimeEnvironmentCatalogChanged } from './catalog/runtime-environment-catalog-broadcast'
import {
  closePendingSubscriptions,
  invalidateRuntimeEnvironmentTransport,
  savedRuntimeEnvironmentsStarted,
  startSavedRuntimeEnvironments
} from '../../runtime/environments/saved-runtime-environments'

const getUserDataPath = getRuntimeEnvironmentRegistryRoot
let handlersRegistered = false

export async function registerRuntimeEnvironmentHandlers(
  store: Store,
  readDesktopConnectorAccount: () => string | null,
  hostInitialization?: Promise<void>,
  shouldSkipRemoteLayoutFrame?: (environmentId: string) => boolean
): Promise<void> {
  closePendingSubscriptions()
  // Opening a desktop window on a running headless serve keeps its live owners and sockets intact.
  const keepLiveServeOwners = !handlersRegistered && savedRuntimeEnvironmentsStarted()
  handlersRegistered = true
  if (!keepLiveServeOwners) {
    // Direct re-registration must not accumulate binary-send listeners.
    resetSharedControlSupport()
  }
  for (const channel of RUNTIME_ENVIRONMENT_HANDLER_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  ipcMain.removeAllListeners('runtimeEnvironments:subscriptionBinary')
  const host = { ipc: ipcMain, isHostWindowDocument }
  registerSavedServerCalls(store, host, readDesktopConnectorAccount, registerDesktopServerCalls)
  registerRuntimeEnvironmentSubscriptionHandlers(
    serverSubscriptionDependencies(store, shouldSkipRemoteLayoutFrame)
  )
  await startSavedRuntimeEnvironments(
    store,
    publishRuntimeEnvironmentCatalogChanged,
    hostInitialization
  )
}

function registerDesktopServerCalls(store: Store): void {
  registerPairedRuntimeBrowserNextTabPlacement(async (environmentId) => {
    const { prepareRuntimeEnvironmentBrowserPlacement, lastKnownServerCanStream } =
      await import('../../runtime/environments/browser-hosting/runtime-environment-browser-placement')
    const enabled = store.getSettings().browserClientHostedRemoteEnabled !== false
    return prepareRuntimeEnvironmentBrowserPlacement(getUserDataPath(), {
      selector: environmentId,
      preference: 'auto',
      enabled,
      requireStatus: true
    }).catch((error) => {
      if (!enabled && lastKnownServerCanStream(environmentId)) {
        return { kind: 'server' }
      }
      throw error
    })
  })

  const invalidateTransport = invalidateRuntimeEnvironmentTransport
  registerLazyIpcHandleGroup(
    [
      'runtimeEnvironments:prepareBrowserClientHostPlacement',
      'runtimeEnvironments:browserClientHostViewer'
    ],
    async (ipc) => {
      const { registerRuntimeEnvironmentBrowserClientHostHandler } =
        await import('./browser-hosting/runtime-environment-browser-client-host-handler')
      registerRuntimeEnvironmentBrowserClientHostHandler(
        {
          getUserDataPath,
          getSettings: () => store.getSettings()
        },
        ipc
      )
    }
  )

  ipcMain.removeHandler('runtimeEnvironments:retryConnectionsNow')
  registerLazyIpcHandleGroup(['runtimeEnvironments:retryConnectionsNow'], async (ipc) => {
    const { registerRuntimeEnvironmentRecoveryHandler } =
      await import('./connectivity/runtime-environment-recovery-handler')
    registerRuntimeEnvironmentRecoveryHandler(ipc)
  })

  registerLazyIpcHandleGroup(['runtimeEnvironments:repairFromPairingCode'], async (ipc) => {
    const { registerRuntimeEnvironmentRepairHandler } =
      await import('./pairing/runtime-environment-repair-handler')
    registerRuntimeEnvironmentRepairHandler({ getUserDataPath, invalidateTransport }, ipc)
  })
}

export function registerRuntimeEnvironmentSubscriptionHandlers(
  args: RuntimeEnvironmentSubscriptionHandlerDependencies
): void {
  ipcMain.handle(
    'runtimeEnvironments:subscribe',
    (event, subscribe: RuntimeEnvironmentSubscribeArgs) => {
      const document = electronDocumentEndpoint(event)
      return openServerSubscription(args, document, subscribe, () => isHostWindowDocument(event))
    }
  )
  const { unsubscribe, sendBinaryToOwnedSubscription } = serverSubscriptionControls(args)
  ipcMain.handle('runtimeEnvironments:unsubscribe', (event, args: { subscriptionId: string }) =>
    unsubscribe(event.sender.id, args.subscriptionId)
  )
  ipcMain.on(
    'runtimeEnvironments:subscriptionBinary',
    (event, args: { subscriptionId?: unknown; bytes?: unknown }) => {
      sendBinaryToOwnedSubscription(event.sender.id, args)
    }
  )
  ipcMain.handle(
    'runtimeEnvironments:sendSubscriptionBinary',
    (event, args: { subscriptionId?: unknown; bytes?: unknown }): boolean =>
      sendBinaryToOwnedSubscription(event.sender.id, args)
  )
}
