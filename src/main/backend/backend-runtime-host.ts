import { adoptDesktopBrowserClientHostId } from '../browser/client-hosts/lifecycle/browser-client-host-id'
import { createHostedBrowserSockets } from './backend-hosted-browser'
import { createDesktopPairing } from './backend-desktop-pairing'
import type { BackendRpcDispatch } from '#shared/backend/backend-port-rpc-limits'
import { setTerminalViewAttributes } from '../runtime/terminal/view/terminal-view-attribute-store'
import { installBackendMobileHost } from './backend-mobile-host'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { installCookieLimitReader } from '../rate-limits/cookie-limit-reader'
import { createBackendAppearance, startBackendThemeSync } from './backend-appearance'
import type { ElectronRequestFactory } from '../host/electron-client-request-fetch'
import { installBackendHttpClient } from './backend-desktop-sync'
import { createBackendBunRuntime } from './backend-desktop-groups-ipc-registration'
import { publishBackendSshHolds, restoreBackendSshHolds } from './backend-ssh-holds'
import { createBackendNoticeSurface } from './backend-notifications'
import { registerBackendSharedBotHosts } from './backend-shared-bot-hosts-ipc-registration'
import { startBackendSsh, withServerStreams } from './backend-ssh-ipc-registration'
import { installBackendHeavyWorkerHost } from '../host/backend-heavy-worker-host'
import { BackendTerminalPreview } from './backend-terminal-preview'
import { installBackendWindowsGitEnvironment } from './backend-catalog-ipc-registration'
import type { BackendDocumentOperation } from './backend-document-peers'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import type {
  BackendBootstrap,
  BackendDocumentBinding
} from '#shared/backend/backend-service-contract'
import {
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  DesktopMetricsSchema,
  type BackendRuntimeCoreIpcHostParams,
  type BackendCoreIpcHostSendChannel
} from '#shared/backend/backend-runtime-contract'
import {
  setNetworkProxySettingsSource,
  setProjectProxySettingsSource
} from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { projectProxyToNetworkSettings } from '#shared/network/project-proxy'
import { getHostProjectProxyStore } from '../network/project-proxy/host-project-proxy-store'
import { setProjectProxyRefreshForwarder } from '../network/project-proxy/refresh-project-browser-proxies'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { setTeammateViewHost } from '../runtime/environments/teammate-view/teammate-view-channel'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../runtime/rpc/methods/eager-rpc-method-registry'
import { acquireProfileStateRuntimeAdmission } from '../persistence/profile-state/access/profile-state-access'
import type { Store } from '../persistence/loading-store/store'
import { BackendCoreProfileShutdown } from './core-profile-shutdown'
import type { BackendExposedCoreServices } from './core-runtime'
import { installBackendPowerSignals } from './backend-power-signals'
import { activateBackendRuntime } from './core-runtime-activation'
import { createBackendCoreIpcHost } from './backend-core-ipc-host'
import { createDesktopCoreUpkeep } from './desktop-core-upkeep'
import { BackendDocumentSenderLifecycle } from './backend-document-sender-lifecycle'
import { backendAgentStatusPublisher } from './backend-core-ipc-registration'
import { createBackendStatusBarVisibility } from './backend-limits-ipc-registration'
import { registerBackendIpcRows } from './backend-ipc-rows'
import { sendBackendHostPush } from './backend-window-broadcast'
import { installBackendJiraBridge } from './backend-jira-bridge'
import { createBackendTerminalIpcHost } from './backend-terminal-ipc-host'
import { attachBackendBrowserRows, type BrowserPageRow } from './backend-browser-rows'
import type { RuntimeBrowserCommandHost } from '../runtime/browser/commands/browser-command-contracts'
import { createBackendRuntimeControl } from './backend-runtime-control'
import { setBrowserHostClientProfileResolver } from '../runtime/browser-host/profiles/browser-host-client-profile-metadata'
import { setManagedBrowserProfileDeleter } from '../runtime/browser-host/profiles/managed-browser-profile-removal'
import {
  backendBrowserCommands,
  backendBrowserServices,
  backendPlacementHost
} from './backend-browser-commands'
import { setRuntimeBrowserCommandsFactory } from '../runtime/browser/installation/runtime-browser-commands-factory'
import { prepareDesktopBackendBrowserHost } from './backend-browser-startup'
import { prepareDesktopBackendSecrets } from './desktop-backend-secret-store'
import type { BackendServiceCleanup } from './service-composition'
import { configureBackendWslHostsGate, createBackendWslStartup } from './backend-wsl-startup'
import { setDesktopCoreWslStartup } from '../orcad/profile-state/orcad-profile-state-startup'
import { startSkillTransactionRecovery } from '../skills/transaction-state/lazy-skill-transaction-startup-recovery'
import { adoptOrcaRootTraceAtEntry } from '../agent-hooks/installation/orca-root-trace'
import { initializeSharedCodexServerRollout } from '../codex/app-server/shared-servers/codex-shared-server-rollout'
import { prepareBackendFirstRunEducation } from '../startup/profile-startup/onboarding-settlement'
import { prepareNodeTerminalFastPath } from '../runtime/node-terminal-fast-path'
import { installBackendTelemetry, type BackendTelemetryHost } from './backend-telemetry-host'
import { profileStateWriterFailureOutcome } from '../persistence/profile-state/writer/profile-state-writer-errors'

export type DesktopBackendRuntimeHost = {
  terminal: ReturnType<typeof createBackendTerminalIpcHost>['direct']
  invokeControl(
    method: string,
    params: unknown,
    signal: AbortSignal,
    binding?: BackendDocumentBinding,
    ports?: Electron.MessagePortMain[]
  ): Promise<unknown>
  invokeDocument: BackendDocumentOperation
}

export async function startDesktopBackendRuntimeHost(args: {
  incarnation: string
  config: BackendBootstrap
  desktopRequest?: ElectronRequestFactory
  control: BackendPortRpc
  registerWorkerReceiver: (receive: ReturnType<typeof installBackendHeavyWorkerHost>) => void
  abortSignal: AbortSignal
  progress: (stage: string) => void
  registerCleanup: (cleanup: BackendServiceCleanup) => void
  runQuitHandlers: () => void
}): Promise<DesktopBackendRuntimeHost> {
  const { config, control, abortSignal, progress, registerCleanup, runQuitHandlers } = args
  args.registerWorkerReceiver(installBackendHeavyWorkerHost(control))
  let desktopDispatcher: RpcDispatcher | undefined
  let activatedRuntime: OrcaRuntimeService | undefined
  let activatedStore: Store | undefined
  let activatedServices: BackendExposedCoreServices | undefined
  let backendTelemetry: BackendTelemetryHost | undefined
  let profileSaveDelayed = false
  let closeObservability: () => Promise<void> = () => Promise.resolve()
  const profileShutdown = new BackendCoreProfileShutdown()
  // Before any gate read: backend-entry ignores inherited env, so take main's resolved gate.
  restoreBackendSshHolds(config.sshHolds)
  if (config.browserHostClientId) {
    adoptDesktopBrowserClientHostId(config.browserHostClientId)
  }
  await configureBackendWslHostsGate(config)
  if (config.orcaRootTrace) {
    adoptOrcaRootTraceAtEntry(config.orcaRootTrace)
  }
  // Retain profile-state runtime admission until after Store writers stop (cleanups run in reverse).
  const profileAdmission = acquireProfileStateRuntimeAdmission(config.paths.userData)
  registerCleanup(() => profileAdmission.release())
  const callHost = (
    params: BackendRuntimeCoreIpcHostParams,
    signal?: AbortSignal,
    dispatch?: BackendRpcDispatch
  ) =>
    control.call(
      BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
      params,
      signal ? AbortSignal.any([signal, abortSignal]) : abortSignal,
      dispatch && { dispatch }
    )
  const environment = getAppEnvironment()
  environment.readDesktopMetrics = async (signal) =>
    DesktopMetricsSchema.parse(await callHost({ op: 'appMetrics' }, signal))
  registerCleanup(() => {
    delete environment.readDesktopMetrics
  })
  const notifyHost = async (
    params: BackendRuntimeCoreIpcHostParams,
    dispatch?: BackendRpcDispatch
  ): Promise<void> => {
    await callHost(params, undefined, dispatch).catch(() => {})
  }
  // Main skips its foundation when the backend owns the core: its WSL steps run at the store load.
  setDesktopCoreWslStartup(
    createBackendWslStartup(
      config,
      progress,
      callHost,
      (reason) => void notifyHost({ op: 'restartToFinishMove', reason })
    )
  )
  const hostSend = (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[]
  ) => notifyHost({ op: 'send', senderId, channel, args })
  const documentLifecycle = new BackendDocumentSenderLifecycle((senderId, port) => {
    if (port) {
      terminalDirect.onRetire(port, 'replaced')
    }
    terminalIpcHost.cleanupSender(senderId)
    coreIpcHost.cleanupSender(senderId)
    onCoreIpcSenderCleanup(senderId)
  })
  const sendToDocument = (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[],
    dispatch?: BackendRpcDispatch
  ) => {
    const documentId = senderId === null ? undefined : documentLifecycle.current(senderId)
    return notifyHost({ op: 'send', senderId, channel, args, documentId }, dispatch)
  }
  const coreIpcHost = createBackendCoreIpcHost({
    push: (senderId, channel, args) => documentLifecycle.push(senderId, channel, args),
    sendToRenderer: (senderId, channel, sendArgs, dispatch) =>
      sendBackendHostPush(sendToDocument, senderId, channel, sendArgs, dispatch)
  })
  registerCleanup(() => coreIpcHost.dispose())
  const appearance = createBackendAppearance(
    coreIpcHost.registrar,
    config.systemPrefersDark ?? true
  )
  if (config.terminalViewAttributes) {
    setTerminalViewAttributes(config.terminalViewAttributes)
  }
  const terminalIpcHost = createBackendTerminalIpcHost(
    createBackendNoticeSurface(callHost, (signal) =>
      control.call(
        BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
        { op: 'desktopAway' },
        AbortSignal.any([signal, abortSignal])
      )
    )
  )
  registerCleanup(() => terminalIpcHost.dispose())
  const statusBarVisibility = createBackendStatusBarVisibility()
  registerCleanup(() => statusBarVisibility.dispose())
  registerCleanup(async () => {
    const closing = closeObservability()
    closeObservability = () => Promise.resolve()
    await closing
  })
  const afterSave: Promise<void>[] = []
  const awaitAfterProfileSave = (pending: Promise<void>): void => {
    pending.catch(() => {})
    afterSave.push(pending)
  }
  registerCleanup(async () => {
    const results = await Promise.allSettled(afterSave)
    for (const result of results) {
      if (result.status === 'rejected') {
        throw result.reason
      }
    }
  })
  const mobile = installBackendMobileHost({ callHost, notifyHost, hostSend, registerCleanup })
  const placementHost = backendPlacementHost(control, abortSignal)
  const hostedBrowser = createHostedBrowserSockets(
    config.paths.userData,
    control,
    placementHost.closeHost,
    config.heldBrowserServers
  )
  registerCleanup(hostedBrowser.dispose)
  const backendBrowser = prepareDesktopBackendBrowserHost(registerCleanup)
  const liveBrowserPages = new Map<string, BrowserPageRow>()
  let browserHost: RuntimeBrowserCommandHost | undefined
  setRuntimeBrowserCommandsFactory(
    (host) => {
      browserHost = host
      return backendBrowserCommands(control, abortSignal, host, liveBrowserPages)
    },
    backendBrowserServices(control, abortSignal)
  )
  registerCleanup(() => setManagedBrowserProfileDeleter(null))
  let httpClient: ReturnType<typeof installBackendHttpClient> | undefined
  registerCleanup(installBackendPowerSignals({ registrar: coreIpcHost.registrar, callHost }))
  await activateBackendRuntime(
    {
      userDataPath: config.paths.userData,
      supervised: true,
      desktopProfile: true,
      ...mobile,
      callPluginDesktop: (action, signal) => callHost({ op: 'plugin', action }, signal),
      windowRestoresTerminals: config.windowRestoresTerminals,
      pluginShortcuts: config.pluginShortcuts,
      onRuntimeRpcStartFailure(failure) {
        void notifyHost({ op: 'runtimeRpcStartFailure', ...failure })
      },
      elevatedTerminalRestart:
        process.platform === 'win32' && config.restartElevatedTerminals
          ? {
              signal: abortSignal,
              confirm: async () =>
                (await callHost({ op: 'confirmElevatedRestart' })) === true && !abortSignal.aborted
            }
          : undefined,
      relayNetwork: () => httpClient?.relayNetwork,
      browsers: {
        async openAccount(url, consoleOrigin) {
          await callHost({ op: 'openExternal', url, consoleOrigin })
        },
        async openSignIn(url) {
          await callHost({ op: 'openSignInPage', url })
        }
      },
      hasSavedTabWindows: config.windowRestore?.records.some((record) => record.kind === 'tab'),
      desktopPairing: createDesktopPairing(placementHost, hostedBrowser),
      desktopTerminal: { ...terminalIpcHost.desktopTerminal, systemAppearance: appearance },
      options: { noPairing: true },
      agentHookEnv: config.isPackaged ? 'production' : 'development',
      ...(config.agentHookEndpointNamespace
        ? { agentHookEndpointNamespace: config.agentHookEndpointNamespace }
        : {}),
      statusBarVisibility: statusBarVisibility.source,
      installDesktopAgentStatusPublisher: backendAgentStatusPublisher(hostSend, terminalIpcHost),
      startDesktopConnections: (runtime, store, connectorLifetime) => {
        // Saved-server cleanup must recognize local teammate views before it inspects held pages.
        desktopDispatcher = new RpcDispatcher({ runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
        setTeammateViewHost({ runtime, dispatcher: desktopDispatcher })
        registerCleanup(() => setTeammateViewHost(null))
        registerBackendSharedBotHosts({
          runtime,
          store,
          coreIpcHost,
          userDataPath: config.paths.userData,
          lifetime: AbortSignal.any([abortSignal, connectorLifetime]),
          awaitAfterProfileSave
        })
        runtime.parts.layout.remoteServerLayouts.partitions.overlay.setDesktopRun(
          config.desktopLaunchId
        )
        return startBackendSsh({
          placementHost,
          pages: documentLifecycle,
          userDataPath: config.paths.userData,
          registerCleanup,
          onLaunchHoldsReady: () =>
            publishBackendSshHolds(
              (value) => void notifyHost({ op: 'sshHolds', value }),
              abortSignal
            ),
          abortSignal,
          runtime,
          store,
          coreIpcHost,
          hostSend,
          callHost,
          awaitAfterProfileSave
        })
      },
      helperRuntime: createBackendBunRuntime((path, held, proven) => {
        void notifyHost({ op: 'bunAotRuntime', path, held, proven })
      }),
      prepareCliLauncher: async () => {},
      prepareSecrets: async () => {
        await prepareDesktopBackendSecrets(
          (method, params, signal) => control.call(method, params, signal),
          abortSignal
        )
      },
      prepareFirstRunEducation: async (store, profileStateAuthority) => {
        backendBrowser.bindStore(store)
        registerCleanup(installCookieLimitReader(control, abortSignal))
        setNetworkProxySettingsSource(() => store.getSettings())
        registerCleanup(() => setNetworkProxySettingsSource(null))
        setProjectProxySettingsSource(async (owner) => {
          const repoId = owner.kind === 'repo' ? owner.id : getRepoIdFromWorktreeId(owner.id)
          const projectId = store
            .getProjectHostSetups()
            .find((setup) => setup.repoId === repoId)?.projectId
          if (!projectId) {
            return null
          }
          return projectProxyToNetworkSettings(await getHostProjectProxyStore().get(projectId))
        })
        registerCleanup(() => setProjectProxySettingsSource(null))
        // Browser profiles live in Electron main; forward the refresh instead of applying it here.
        setProjectProxyRefreshForwarder(() => notifyHost({ op: 'projectProxyChanged' }))
        registerCleanup(() => setProjectProxyRefreshForwarder(null))
        // Publishes the saved proxy before telemetry or hooks can emit; main waits for this per backend run.
        httpClient = installBackendHttpClient(
          store,
          callHost,
          args.desktopRequest,
          abortSignal,
          control
        )
        registerCleanup(httpClient.dispose)
        // First desktop callback after store load, before worktree recovery can launch Git.
        if (process.platform === 'win32') {
          registerCleanup(await installBackendWindowsGitEnvironment(store, config.isPackaged))
        }
        await Promise.all([
          prepareBackendFirstRunEducation(store, config),
          initializeSharedCodexServerRollout(
            config.build,
            store.getSettings().telemetry?.installId ?? null
          )
        ])
        backendTelemetry = installBackendTelemetry({
          config,
          store,
          control,
          registerCleanup,
          profileStateAuthority
        })
        await prepareNodeTerminalFastPath(store, {
          userDataPath: config.paths.userData,
          appVersion: config.build,
          isPackaged: config.isPackaged
        })
      },
      getUsageTelemetry: () => backendTelemetry?.usageTelemetry,
      getAutomationTelemetryTick: () => backendTelemetry?.onAutomationTelemetryTick,
      startSkillTransactionRecovery: () => startSkillTransactionRecovery(config.paths.userData),
      onPersistenceSaveDelayChanged: (delayed) => {
        profileSaveDelayed = delayed
        void notifyHost({ op: 'profileSaveDelay', delayed })
      },
      onPersistenceFailure: (error) => {
        console.error('[persistence] Saving has stopped. Restart Orca before continuing.', error)
        void notifyHost({
          op: 'profileSaveFailure',
          message: error.message,
          outcome: profileStateWriterFailureOutcome(error)
        })
      },
      runQuitHandlers,
      onProgress: progress,
      exposeRuntime(runtime, store, services) {
        activatedRuntime = runtime
        activatedStore = store
        activatedServices = services
      }
    },
    registerCleanup,
    profileShutdown,
    (close) => {
      closeObservability = close
    }
  )
  if (!desktopDispatcher || !activatedRuntime || !activatedStore || !activatedServices) {
    throw new Error('Backend runtime activation did not expose runtime.')
  }
  const dispatcher = desktopDispatcher
  const runtime = activatedRuntime
  const updateBrowserRows = attachBackendBrowserRows(runtime, liveBrowserPages)
  registerCleanup(() => setBrowserHostClientProfileResolver(null))
  const store = activatedStore
  startBackendThemeSync(
    appearance,
    coreIpcHost.registrar,
    store,
    config.paths.userData,
    abortSignal
  )
  // Reseed initial or replacement save-delay state so a restarted backend clears stale delay banners.
  void notifyHost({ op: 'profileSaveDelay', delayed: profileSaveDelayed })
  registerCleanup(installBackendJiraBridge(control, abortSignal))
  terminalIpcHost.attachRuntime(runtime)
  const previews = new BackendTerminalPreview(runtime)
  registerCleanup(() => previews.dispose())
  const onCoreIpcSenderCleanup = await registerBackendIpcRows({
    windowRestore: config.windowRestore,
    userDataPath: config.paths.userData,
    desktopPid: config.desktopPid,
    coreIpcHost,
    runtime,
    store,
    services: activatedServices,
    hostSend,
    callHost,
    notifyHost,
    setWindowSurface: (surface) => terminalIpcHost.setWindowSurface(surface),
    applyStatusBarVisibility: statusBarVisibility.apply,
    registerCleanup,
    telemetry: backendTelemetry,
    awaitAfterProfileSave
  })
  coreIpcHost.reportMissingHandlers()
  const upkeep = createDesktopCoreUpkeep({ runtime, store, userDataPath: config.paths.userData })
  registerCleanup(() => upkeep.dispose())
  const terminalDirect = previews.withPty(terminalIpcHost.direct)
  registerCleanup(() => documentLifecycle.dispose())

  return {
    terminal: withServerStreams(
      terminalDirect,
      documentLifecycle,
      runtime,
      store,
      callHost,
      coreIpcHost,
      (sender, channel, args) => {
        void coreIpcHost
          .invoke({ channel, senderId: sender.id, args }, abortSignal, sender)
          .catch(() => {})
      }
    ),
    ...createBackendRuntimeControl({
      incarnation: args.incarnation,
      userDataPath: config.paths.userData,
      plugins: activatedServices.plugins,
      control,
      store,
      runtime,
      coreIpcHost,
      terminalIpcHost,
      documentLifecycle,
      dispatcher,
      upkeep,
      hostedBrowser,
      updateBrowserRows,
      browserHost,
      backendTelemetry
    })
  }
}
