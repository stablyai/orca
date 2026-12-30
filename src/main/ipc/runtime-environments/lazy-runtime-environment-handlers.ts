import type { Store } from '../../persistence/loading-store/store'
import {
  registerManagedServerActions,
  type ManagedServerActions
} from '../../runtime/hosts/management/managed-server-actions-registry'
import { registerManagedHostAgentHookStatusReader } from '../../runtime/hosts/management/managed-host-agent-hook-status-registry'
import { registerLazyIpcGroup, type IpcHandleRegistrar } from '../lazy-ipc-group'
import { clearPublishedManagedServer } from '../../ssh/application/ssh-renderer-broadcast'
import { registerPairedRuntimeBrowserNextTabPlacement } from '../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state'

export type LazyRuntimeEnvironmentHandlersOptions = {
  store: Store
  getUserDataPath: () => string
  invalidateTransport: (environmentId: string) => Promise<void>
}

function createLazyManagedServerActions(
  options: LazyRuntimeEnvironmentHandlersOptions
): ManagedServerActions {
  let cached: Promise<ManagedServerActions> | null = null
  const load = (): Promise<ManagedServerActions> => {
    if (!cached) {
      cached = Promise.all([
        import('../../runtime/environments/managed-orcad/managed-orcad-actions'),
        import('../../runtime/environments/managed-orcad/runtime-environment-managed-tunnel')
      ])
        .then(([{ createManagedOrcadActions }, { clearManagedServerNotes }]) =>
          createManagedOrcadActions({
            getUserDataPath: options.getUserDataPath,
            getActiveEnvironmentId: () => options.store.getSettings().activeRuntimeEnvironmentId,
            invalidateTransport: options.invalidateTransport,
            clearHostServerStatus: clearPublishedManagedServer,
            clearHostServerNotes: clearManagedServerNotes,
            store: options.store
          })
        )
        .catch((error) => {
          cached = null
          throw error
        })
    }
    return cached
  }
  return {
    status: async (selector, options) => (await load()).status(selector, options),
    update: async (selector, force, pastLiveTerminals, endInProcessTerminals) =>
      (await load()).update(selector, force, pastLiveTerminals, endInProcessTerminals),
    rollback: async (selector) => (await load()).rollback(selector),
    recover: async (selector, acceptChangedState) =>
      (await load()).recover(selector, acceptChangedState),
    stop: async (selector) => (await load()).stop(selector),
    cancelStop: async (selector) => (await load()).cancelStop(selector),
    forget: async (selector) => (await load()).forget(selector),
    forgetRedundant: async (selector) => (await load()).forgetRedundant(selector)
  }
}

export function registerLazyRuntimeEnvironmentHandlers(
  options: LazyRuntimeEnvironmentHandlersOptions,
  registrar: IpcHandleRegistrar
): void {
  const { store, getUserDataPath, invalidateTransport } = options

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

  registerLazyIpcGroup(
    registrar,
    ['runtimeEnvironments:linkSshAccess', 'runtimeEnvironments:unlinkSshAccess'],
    async (ipc) => {
      const { registerRuntimeSshAccessHandlers } =
        await import('./connectivity/runtime-ssh-access-handlers')
      registerRuntimeSshAccessHandlers({ getUserDataPath, invalidateTransport }, ipc)
    }
  )

  registerLazyIpcGroup(
    registrar,
    ['runtimeEnvironments:deployOrcad', 'runtimeEnvironments:getOrcadStatus'],
    async (ipc) => {
      const { registerOrcadRuntimeLifecycleHandlers } =
        await import('./managed-orcad/orcad-runtime-lifecycle-handlers')
      registerOrcadRuntimeLifecycleHandlers({ getUserDataPath }, ipc)
    }
  )

  registerLazyIpcGroup(
    registrar,
    [
      'runtimeEnvironments:convertSshHostToManagedOrcad',
      'runtimeEnvironments:listPendingOrcadMigrations'
    ],
    async (ipc) => {
      const { registerOrcadRuntimeConversionHandlers } =
        await import('./managed-orcad/orcad-runtime-conversion-handlers')
      registerOrcadRuntimeConversionHandlers(getUserDataPath, ipc)
    }
  )

  registerLazyIpcGroup(
    registrar,
    [
      'runtimeEnvironments:previewOrcadDeltaMove',
      'runtimeEnvironments:moveOrcadDelta',
      'runtimeEnvironments:keepOrcadServerVersion'
    ],
    async (ipc) => {
      const { registerOrcadDeltaMoveHandlers } =
        await import('./managed-orcad/orcad-delta-move-handlers')
      registerOrcadDeltaMoveHandlers(getUserDataPath, ipc)
    }
  )

  registerLazyIpcGroup(
    registrar,
    ['runtimeEnvironments:allowOrcadMoveLeavingBehind'],
    async (ipc) => {
      const { registerOrcadLeaveBehindHandlers } =
        await import('./managed-orcad/orcad-leave-behind-handlers')
      registerOrcadLeaveBehindHandlers(ipc)
    }
  )

  // CLI runtime RPC uses managedServer actions even before any desktop maintenance IPC fires.
  registerManagedServerActions(createLazyManagedServerActions(options))
  registerManagedHostAgentHookStatusReader(async () => {
    const { readManagedHostAgentHookStatuses } =
      await import('../../runtime/environments/managed-orcad/managed-host-agent-hook-status')
    return readManagedHostAgentHookStatuses(getUserDataPath)
  })
  registerLazyIpcGroup(
    registrar,
    [
      'runtimeEnvironments:updateOrcad',
      'runtimeEnvironments:rollbackOrcad',
      'runtimeEnvironments:recoverOrcad',
      'runtimeEnvironments:restartOrcad',
      'runtimeEnvironments:reclaimOrcadStaleLock',
      'runtimeEnvironments:stopOrcad',
      'runtimeEnvironments:cancelOrcadStop',
      'runtimeEnvironments:forgetOrcad'
    ],
    async (ipc) => {
      const [{ registerOrcadRuntimeMaintenanceHandlers }, { clearManagedServerNotes }] =
        await Promise.all([
          import('./managed-orcad/orcad-runtime-maintenance-handlers'),
          import('../../runtime/environments/managed-orcad/runtime-environment-managed-tunnel')
        ])
      registerOrcadRuntimeMaintenanceHandlers(
        {
          getUserDataPath,
          getActiveEnvironmentId: () => store.getSettings().activeRuntimeEnvironmentId,
          invalidateTransport,
          clearHostServerStatus: clearPublishedManagedServer,
          clearHostServerNotes: clearManagedServerNotes,
          store
        },
        ipc
      )
    }
  )
}
