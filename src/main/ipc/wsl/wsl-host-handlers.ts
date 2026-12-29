import { canCreateWslHostService } from './wsl-host-service-availability'
import {
  isWslHostIdleStopped,
  withWslHostIdleStop
} from '../../wsl/host-lifecycle/wsl-host-idle-stop'
import { WSL_HOST_HANDLER_CHANNELS } from './wsl-host-handler-channels'
import { ipcMain } from 'electron'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'
import { noteWslHostUserAction } from '../../wsl/host-lifecycle/wsl-host-user-actions'
import type {
  WslHostAddResult,
  WslHostCapability
} from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { Store } from '../../persistence/loading-store/store'
import { createWslHostConnector } from '../../wsl/host-lifecycle/wsl-host-connector'
import {
  releaseUnwantedWslHolders,
  wslHolderKeepPolicy
} from '../../wsl/host-lifecycle/wsl-orphan-holder-release'
import {
  createFakeWslHostConnector,
  readFakeWslHostsConfig
} from '../../wsl/host-lifecycle/wsl-host-e2e-fake-connector'
import { hasOrcadTemplate } from '../../orcad/artifact-slots/orcad-artifact-materializer'
import { WslHostService } from '../../wsl/host-lifecycle/wsl-host-service'
import { WslHostVisibleWorkByWindow } from './wsl-host-visible-work-windows'
import type { WslHostAutomationWake } from '../../wsl/host-lifecycle/wsl-host-automation-wake'
import { lookForLegacyWslAuthLater } from './wsl-legacy-auth-look-wiring'
import { createWslHostAutomationWake } from './wsl-host-automation-wake-wiring'
import { retryWslMoveRewriteOnHostReady } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-rewrite-retry'
import { wslHostsAcceptNewWork } from '../../wsl/host-lifecycle/wsl-host-gate'
import { wslHostCapability } from './wsl-host-capability'
import {
  pushWslHostCapabilityOnNewWorkChange,
  wslHostWindowPublishers
} from './wsl-host-window-broadcast'
import { wslHostAddRefusal } from '../../wsl/host-lifecycle/wsl-host-add-admission'
import {
  getWslHostService,
  setWslHostPhoneGate,
  setWslHostService
} from '../../wsl/host-lifecycle/wsl-host-service-instance'
import { WslHostPhoneGate } from '../../wsl/host-lifecycle/wsl-host-phone-reach'
import { readWslHostRecordsQuietly } from '../../wsl/host-lifecycle/wsl-host-connection-record'
import { retireRemovedRuntimeEnvironment } from '../../runtime/environments/catalog/runtime-environment-removal-cleanup'
import { getRuntimeEnvironmentStatus } from '../../runtime/environments/status/runtime-environment-status-probe'
import { reconcileWslHostBridgePorts } from '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import { changesWslHostAccounts } from '../../wsl/orcad/wsl-orcad-host-account-push'
import {
  addWslHostThenSeedPermission,
  forgetPushesOfRemovedHosts,
  pushHostAccounts,
  pushHostChatAutoName,
  pushMovedProjectConfig,
  seedHostPermission
} from './wsl-host-desktop-settings-push'
import { wslHostConnectOptions } from '../../wsl/host-lifecycle/wsl-host-connect-request'
import { wireWslNodeRuntimePrefetch } from '../../wsl/execution/wsl-node-runtime-prefetch'
import { isWslHostsSettingOn } from '../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { wslHostRuntimeAccess } from './wsl-host-runtime-access'
import {
  registerWslHostLaunchHandlers,
  startWslHostServiceThenLaunchConnect
} from './wsl-host-launch-wiring'

type WslHostHandlerArgs = {
  hostInitialization?: Promise<void>
  store: Store
  getUserDataPath: () => string
  invalidateTransport: (environmentId: string) => Promise<void> | void
}

async function createService(args: WslHostHandlerArgs): Promise<WslHostService | null> {
  if (!canCreateWslHostService()) {
    return null
  }
  const fake = import.meta.env.MODE === 'e2e' ? readFakeWslHostsConfig() : null
  // Before any bridge connects or the window lists servers: a crash mid-save must not hide a host.
  try {
    for (const environmentId of await reconcileWslHostBridgePorts(args.getUserDataPath())) {
      console.warn(`[wsl-hosts] Realigned ${environmentId}'s bridge port with its pairing.`)
    }
  } catch (error) {
    console.warn('[wsl-hosts] Could not check WSL host records against their pairings:', error)
  }
  let automationWake: WslHostAutomationWake | null = null
  const runGate = {
    isEnabled: () => isWslHostsSettingOn(args.store.getSettings()),
    hasServerFiles: fake ? () => fake.serverFiles !== 'missing' : hasOrcadTemplate
  }
  const created = new WslHostService({
    userDataPath: args.getUserDataPath,
    ...runGate,
    ...wslHostWindowPublishers,
    pairingChanged: (environmentId) => void args.invalidateTransport(environmentId),
    ready: (environmentId, distro) => {
      void getRuntimeEnvironmentStatus(args.getUserDataPath(), environmentId, undefined, {
        reconnect: true
      }).catch(() => {})
      pushHostAccounts(args.getUserDataPath, environmentId, distro)
      pushHostChatAutoName(args.getUserDataPath, environmentId, args.store)
      void pushMovedProjectConfig(args.getUserDataPath(), environmentId, args.store)
      void automationWake?.learn(environmentId)
      void retryWslMoveRewriteOnHostReady(args.getUserDataPath(), environmentId).catch(() => {})
      lookForLegacyWslAuthLater(distro, () => created.isConnected(environmentId))
    },
    removed: (environmentId) => {
      automationWake?.forget(environmentId)
      return retireRemovedRuntimeEnvironment(
        environmentId,
        args.invalidateTransport,
        args.store,
        args.getUserDataPath()
      )
    }
  })
  const onChange: typeof created.handleConnectionChange = (distro, connection, status) =>
    created
      .handleConnectionChange(distro, connection, withWslHostIdleStop(distro, connection, status))
      .catch((error: unknown) =>
        console.warn('[wsl-hosts] Could not publish connection change', error)
      )
  const isKnownDistro = async (distro: string): Promise<boolean> =>
    await created.isKnownDistro(distro)
  const runtime = wslHostRuntimeAccess(args.getUserDataPath)
  const connector = fake
    ? createFakeWslHostConnector(fake, onChange, { isKnownDistro, runtime })
    : createWslHostConnector({
        userDataPath: args.getUserDataPath(),
        onChange,
        hasUserVisibleWork: async (distro) => await created.hasUserVisibleWork(distro),
        isKnownDistro,
        runtime,
        isEnabled: runGate.isEnabled
      })
  created.attach(connector)
  setWslHostPhoneGate(
    new WslHostPhoneGate({
      statuses: () => created.getStatuses(),
      records: async () => await readWslHostRecordsQuietly(args.getUserDataPath()),
      connector,
      // A phone may wake a host Orca itself stopped idle, never one the user stopped.
      wakeIdleStopped: async (environmentId) => {
        if (!isWslHostIdleStopped(environmentId)) {
          return false
        }
        await created.ensureForRuntimeCall(environmentId, () => true, true)
        return true
      },
      reconnectRequested: (environmentId, evenIdleStopped) =>
        created.reconnectRequested(environmentId, evenIdleStopped),
      ...runGate
    })
  )
  automationWake = createWslHostAutomationWake(args.getUserDataPath, created)
  return created
}

async function startService(args: WslHostHandlerArgs): Promise<WslHostService | null> {
  const created = await createService(args)
  if (!created) {
    return null
  }
  setWslHostService(created)
  if (
    process.platform === 'win32' &&
    !(import.meta.env.MODE === 'e2e' && readFakeWslHostsConfig()) &&
    created.hasServerFiles()
  ) {
    wireWslNodeRuntimePrefetch({ store: args.store, userDataPath: args.getUserDataPath() })
  }
  forgetPushesOfRemovedHosts()
  args.store.onSettingsChanged((updates, settings) => {
    const ready = (): ReturnType<typeof created.getStatuses> =>
      created.getStatuses().filter((status) => status.state === 'ready')
    if (changesWslHostAccounts(updates)) {
      for (const status of ready()) {
        pushHostAccounts(args.getUserDataPath, status.environmentId, status.distro)
      }
    }
    if (
      'nativeChatAutoName' in updates ||
      'antigravityChatNaming' in updates ||
      'sourceControlAi' in updates
    ) {
      for (const status of ready()) {
        pushHostChatAutoName(args.getUserDataPath, status.environmentId, args.store)
      }
    }
    if ('experimentalWslHosts' in updates) {
      void created.enabledChanged(isWslHostsSettingOn(settings)).catch((error) => {
        console.warn('[wsl-hosts] Could not apply the WSL hosts setting:', error)
      })
    }
  })
  startWslHostServiceThenLaunchConnect(created)
  return created
}

let gatedOffHoldersReleased = false

/**
 * With the gate closed, a launch still releases orphans (no host record, or a pending Remove)
 * but keeps every host's holder: a tester reopening Orca without the gate must not end a live
 * host's sessions. With no holder recorded it touches nothing beyond one folder check.
 */
function releaseHoldersWhileGatedOff(userDataPath: string): void {
  if (process.platform !== 'win32' || gatedOffHoldersReleased) {
    return
  }
  gatedOffHoldersReleased = true
  void releaseUnwantedWslHolders({
    userDataPath,
    isWanted: wslHolderKeepPolicy({ userDataPath, keepHostHolders: true })
  }).catch((error: unknown) => {
    console.warn('[wsl-hosts] Could not release orphaned WSL distro holders:', error)
  })
}

export async function registerWslHostHandlers(args: WslHostHandlerArgs): Promise<void> {
  for (const channel of WSL_HOST_HANDLER_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  // Install no API without a service, matching the preload gate.
  if (!canCreateWslHostService()) {
    releaseHoldersWhileGatedOff(args.getUserDataPath())
    return
  }
  let wsl: WslHostService
  const ready = (async () => {
    await args.hostInitialization
    const service = getWslHostService() ?? (await startService(args))
    if (!service) {
      throw new Error('WSL host service is unavailable')
    }
    wsl = service
  })()
  const handle: typeof ipcMain.handle = (channel, listener) =>
    ipcMain.handle(channel, async (...params) => {
      await ready
      return listener(...params)
    })
  handle('wslHosts:listDistros', () => wsl.listDistros())
  handle(
    'wslHosts:add',
    async (
      _event,
      request: { distro: string; startIfStopped?: boolean; setAsideLeftovers?: boolean }
    ): Promise<WslHostAddResult> => {
      // Serve-only, or a block learned this run, keeps saved hosts working but admits none.
      if (!wslHostsAcceptNewWork()) {
        return wslHostAddRefusal('disabled', 'newWorkPaused')
      }
      const result = await addWslHostThenSeedPermission(
        () => wsl.add(request),
        (environmentId) =>
          seedHostPermission(args.getUserDataPath(), args.store.getSettings(), environmentId)
      )
      if (result.ok) {
        noteWslHostUserAction({ kind: 'added', distro: request.distro })
      }
      return result
    }
  )
  handle('wslHosts:remove', async (_event, request: { environmentId: string }) => {
    if (args.store.getSettings().activeRuntimeEnvironmentId === request.environmentId) {
      throw new Error(
        'This server is the default host for new projects. Make another host the default in Remote Orca servers settings before removing it.'
      )
    }
    return wsl.remove(request.environmentId)
  })
  handle(
    'wslHosts:connect',
    (
      _event,
      request: {
        environmentId: string
        intent?: unknown
        pastLiveTerminals?: unknown
        withdrawPendingRemoval?: unknown
        acceptReplacedDistro?: unknown
        setAsideLeftovers?: unknown
      }
    ) => wsl.connect(request.environmentId, wslHostConnectOptions(request))
  )
  const capability = (): WslHostCapability => wslHostCapability(wsl, args.store)
  handle('wslHosts:getCapability', capability)
  void ready.then(() => pushWslHostCapabilityOnNewWorkChange(capability)).catch(() => {})
  handle('wslHosts:getStatuses', () => wsl.getStatuses())
  registerWslHostLaunchHandlers(handle, args.getUserDataPath)
  const visibleWork = new WslHostVisibleWorkByWindow()
  handle('wslHosts:setVisibleWork', (event, request: { environmentIds: string[] }) => {
    const sender = event.sender
    const windowId = sender.id
    const ids = Array.isArray(request.environmentIds) ? request.environmentIds : []
    if (!visibleWork.has(windowId)) {
      const lifetime = abortWhenRendererGone(sender)
      lifetime.signal.addEventListener(
        'abort',
        () => wsl.setVisibleWork(visibleWork.forget(windowId)),
        { once: true }
      )
    }
    wsl.setVisibleWork(visibleWork.report(windowId, ids))
  })
  // A workspace on this host became active: connects a running distro, never boots it.
  handle(
    'wslHosts:focusHost',
    async (_event, request: { environmentId: string | null; automatic?: boolean }) => {
      // null: the user is on a workspace that isn't on a WSL host.
      await wsl.focusHost(
        typeof request?.environmentId === 'string' ? request.environmentId : null,
        request?.automatic === true
      )
    }
  )
  await ready
}
