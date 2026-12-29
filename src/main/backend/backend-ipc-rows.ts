import { registerBackendEmulatorHandlers } from './backend-emulator-ipc-registration'
import { registerBackendEphemeralVmHandlers } from './backend-ephemeral-vm-ipc-registration'
import type {
  BackendWindowRestore,
  BackendStatusBarVisibilitySnapshot
} from '#shared/backend/backend-window-host-contract'
import { installBackendNotifications } from './backend-notifications'
import type {
  BackendCoreIpcHostSendChannel,
  BackendRuntimeCoreIpcHostParams
} from '#shared/backend/backend-runtime-contract'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerBackendPluginHandlers } from './backend-plugins-ipc-registration'
import { registerBackendAccountsIpcHandlers } from './backend-accounts-ipc-registration'
import { registerBackendCatalogIpcHandlers } from './backend-catalog-ipc-registration'
import type { BackendCoreIpcHost } from './backend-core-ipc-host'
import { registerBackendCoreIpcHandlers } from './backend-core-ipc-registration'
import { registerBackendSpeech } from './backend-desktop-groups-ipc-registration'
import { registerBackendUninstall } from './backend-uninstall-ipc-registration'
import { registerBackendDesktopCoreCalls } from './backend-desktop-core-ipc-registration'
import { registerBackendDesktopStateIpcHandlers } from './backend-desktop-state-ipc-registration'
import { installBackendDesktopSync } from './backend-desktop-sync'
import { registerBackendFilesystemIpcHandlers } from './backend-filesystem-ipc-registration'
import { registerBackendIntegrationIpcHandlers } from './backend-integration-ipc-registration'
import {
  createBackendLimitsWindowSync,
  registerBackendLimitsIpcHandlers
} from './backend-limits-ipc-registration'
import { registerBackendNativeChatIpcHandlers } from './backend-native-chat-ipc-registration'
import { registerBackendLocalToolsIpcHandlers } from './backend-local-tools-ipc-registration'
import { registerBackendMobileIpcHandlers } from './backend-mobile-ipc-registration'
import { registerBackendNotebookIpcHandlers } from './backend-notebook-ipc-registration'
import { registerBackendOrcaProfilesIpcHandlers } from './backend-orca-profiles-ipc-registration'
import { installDesktopCoreUpkeep } from './desktop-core-upkeep'
import { registerBackendStarNag } from './backend-star-nag-ipc-registration'
import { registerBackendSkillsIpcHandlers } from './backend-skills-ipc-registration'
import { registerBackendTelemetryIpcHandlers } from './backend-telemetry-ipc-registration'
import type { BackendTelemetryHost } from './backend-telemetry-host'
import { installBackendTeamRulesFeed } from './backend-team-rules-feed'
import type { BackendDesktopWindowSurface } from './backend-terminal-ipc-host'
import { registerBackendTerminalServiceIpcHandlers } from './backend-terminal-service-ipc-registration'
import { installBackendWindowBroadcast } from './backend-window-broadcast'
import { registerBackendWindowGraphIpcHandlers } from './backend-window-graph-ipc-registration'
import { installBackendWindowHost } from './backend-window-host'
import { installBackendWindowRelays } from './backend-window-relays'
import { installBackendWslReask } from './backend-wsl-reask-ipc-registration'
import type { BackendExposedCoreServices } from './core-runtime'
import type { BackendServiceCleanup } from './service-composition'

export type RegisterBackendIpcRowsOptions = {
  windowRestore?: BackendWindowRestore
  userDataPath: string
  desktopPid?: number
  coreIpcHost: BackendCoreIpcHost
  runtime: OrcaRuntimeService
  store: Store
  services: BackendExposedCoreServices
  hostSend: (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[]
  ) => Promise<void>
  callHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
  notifyHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<void>
  setWindowSurface: (surface: BackendDesktopWindowSurface | null) => void
  applyStatusBarVisibility?: (next: BackendStatusBarVisibilitySnapshot) => void
  registerCleanup: (cleanup: BackendServiceCleanup) => void
  telemetry?: BackendTelemetryHost
  awaitAfterProfileSave?: (pending: Promise<void>) => void
}

/** Registers every backend-owned desktop IPC row on `coreIpcHost` and returns sender cleanup. */
export async function registerBackendIpcRows(
  options: RegisterBackendIpcRowsOptions
): Promise<(senderId: number) => void> {
  const {
    userDataPath,
    desktopPid,
    coreIpcHost,
    runtime,
    store,
    services,
    hostSend,
    callHost,
    notifyHost,
    setWindowSurface,
    applyStatusBarVisibility,
    registerCleanup,
    telemetry,
    awaitAfterProfileSave
  } = options
  const hasLiveDesktopRenderer = (): boolean => coreIpcHost.syntheticSenderCount() > 0
  const senderCleanups: ((senderId: number) => void)[] = []
  const ipcOptions = {
    userDataPath,
    registrar: coreIpcHost.registrar,
    runtime,
    store,
    services,
    hasLiveDesktopRenderer,
    hostSend,
    callHost
  }

  registerCleanup(installBackendTeamRulesFeed(notifyHost))
  registerCleanup(installBackendWindowBroadcast(hostSend))
  registerBackendEphemeralVmHandlers(ipcOptions)
  if (services.plugins) {
    registerBackendPluginHandlers(services.plugins, store, coreIpcHost.registrar)
  }
  registerCleanup(installDesktopCoreUpkeep(ipcOptions))
  registerCleanup(installBackendWslReask(ipcOptions))
  registerCleanup(registerBackendAccountsIpcHandlers({ ...ipcOptions, notifyHost }))
  registerCleanup(registerBackendLimitsIpcHandlers(ipcOptions))
  registerCleanup(registerBackendLocalToolsIpcHandlers(ipcOptions))
  registerBackendCoreIpcHandlers({
    ...ipcOptions,
    hostTrash: (path) => callHost({ op: 'trash', path }).then(() => {}),
    onSenderCleanupRegistered: (cb) => {
      senderCleanups.push(cb)
    }
  })
  registerCleanup(await registerBackendDesktopStateIpcHandlers(ipcOptions))
  const disposeFilesystem = registerBackendFilesystemIpcHandlers(ipcOptions)
  const disposeNotebooks = registerBackendNotebookIpcHandlers(ipcOptions)
  const disposeCatalog = registerBackendCatalogIpcHandlers(ipcOptions)
  // Start stopping notebook kernels beside the final profile save; wait for exit afterward so a
  // wedged bridge never holds the save and no kernel outlives Orca.
  registerCleanup(async () => {
    const stoppingNotebooks = disposeNotebooks()
    stoppingNotebooks.catch(() => {})
    awaitAfterProfileSave?.(stoppingNotebooks)
    const results = await Promise.allSettled([
      disposeCatalog(),
      disposeFilesystem(),
      ...(awaitAfterProfileSave ? [] : [stoppingNotebooks])
    ])
    const failures = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : []
    )
    if (failures.length === 1) {
      throw failures[0]
    }
    if (failures.length > 1) {
      throw new AggregateError(failures, 'backend_watcher_cleanup_failed')
    }
  })
  registerCleanup(registerBackendOrcaProfilesIpcHandlers(ipcOptions))
  registerCleanup(registerBackendEmulatorHandlers(ipcOptions))
  registerBackendSpeech(ipcOptions)
  registerBackendMobileIpcHandlers(coreIpcHost.registrar, services.rpc)
  registerBackendSkillsIpcHandlers(ipcOptions)
  registerCleanup(registerBackendNativeChatIpcHandlers(ipcOptions))
  registerCleanup(registerBackendTerminalServiceIpcHandlers({ ...ipcOptions, desktopPid }))
  const relays = installBackendWindowRelays({
    runtime,
    coreIpcHost,
    callHost,
    notifyHost,
    setWindowSurface,
    applyStatusBarVisibility,
    syncLimitsWindows: services.accountServices
      ? createBackendLimitsWindowSync(services.accountServices.rateLimits, hostSend)
      : undefined
  })
  if (process.platform === 'win32' || import.meta.env.MODE === 'e2e') {
    const { registerBackendWslMoves } = await import('./backend-wsl-move-ipc-registration')
    registerBackendWslMoves(options, relays.moveWindows)
  }
  senderCleanups.push(relays.onSenderCleanup)
  registerCleanup(relays.dispose)
  const startStarNag = registerBackendStarNag(options, relays.starNagWindows)
  relays.afterFirstWindow(() => {
    startStarNag()
    // The first visible chat subscribes to the worker dock. Warm its chunk before the first switch.
    if (process.versions.electron) {
      void import('../runtime/rpc/methods/orchestration/orchestration').catch((error) =>
        console.warn('[backend] Could not warm chat commands:', error)
      )
    }
  })
  registerCleanup(
    registerBackendWindowGraphIpcHandlers({
      ...ipcOptions,
      onWindowLifecycle: relays.onWindowLifecycle
    })
  )
  registerCleanup(installBackendDesktopSync(ipcOptions, notifyHost))
  registerCleanup(installBackendNotifications(ipcOptions, notifyHost))
  const windowHost = installBackendWindowHost({
    windowRestore: options.windowRestore,
    ...ipcOptions,
    onWindowRowOpened: relays.ensureRow,
    onRestoreFinished: relays.onRestoreFinished
  })
  registerCleanup(windowHost.dispose)
  await windowHost.installed
  registerCleanup(registerBackendDesktopCoreCalls({ ...ipcOptions, notifyHost }))
  registerBackendUninstall(ipcOptions)
  if (telemetry) {
    registerCleanup(
      registerBackendTelemetryIpcHandlers({ store, registrar: coreIpcHost.registrar, telemetry })
    )
  }
  registerBackendIntegrationIpcHandlers({
    ...ipcOptions,
    hasLiveSender: (senderId) => coreIpcHost.hasLiveSender(senderId)
  })

  return (senderId) => {
    for (const cleanup of senderCleanups) {
      cleanup(senderId)
    }
  }
}
