import type { DesktopBackendRuntimeHost } from './backend-runtime-host-contract'
export type { DesktopBackendRuntimeHost } from './backend-runtime-host-contract'
import {
  PLUGIN_DESKTOP_METHOD,
  type PluginDesktopRequest
} from '../plugins/plugin-desktop-snapshot'
import { adoptDesktopBrowserClientHostId } from '../browser/client-hosts/lifecycle/browser-client-host-id'
import { HOSTED_BROWSER } from '#shared/backend/backend-hosted-browser'
import { createHostedBrowserSockets } from './backend-hosted-browser'
import type { BackendRpcDispatch } from '#shared/backend/backend-port-rpc-limits'
import { createBackendBunRuntime } from './backend-desktop-groups-ipc-registration'
import { SERVER_CALL } from '#shared/backend/backend-server-calls'
import { invokeServerCall } from './backend-server-calls'
import { createDesktopPairing } from './backend-desktop-pairing'
import { installCookieLimitReader } from '../rate-limits/cookie-limit-reader'
import {
  dispatchBackendCoreInvoke,
  dispatchDesktopRuntime
} from './backend-desktop-runtime-dispatch'
import { BACKEND_DOCUMENT_OPEN } from '#shared/backend/backend-service-constants'
import { publishBackendSshHolds, restoreBackendSshHolds } from './backend-ssh-holds'
import { registerBackendSharedBotHosts } from './backend-shared-bot-hosts-ipc-registration'
import { startBackendSsh, withServerStreams } from './backend-ssh-ipc-registration'
import { installBackendHeavyWorkerHost } from '../host/backend-heavy-worker-host'
import { createBackendNoticeSurface } from './backend-notifications'
import type { ElectronRequestFactory } from '../host/electron-client-request-fetch'
import { installBackendHttpClient } from './backend-desktop-sync'
import {
  setBackgroundWindowOpener,
  setMobilePairingUiOpener
} from '../window/activation/background-window-open'
import { BackendTerminalPreview } from './backend-terminal-preview'
import { installBackendWindowsGitEnvironment } from './backend-catalog-ipc-registration'
import type { BackendPortRpc } from '../../shared/backend/backend-port-rpc'
import {
  BACKEND_PUBLIC_USAGE_METHOD,
  UsageCallParams,
  type BackendBootstrap
} from '../../shared/backend/backend-service-contract'
import {
  BACKEND_BROWSER_VIEWER,
  BACKEND_BROWSER_HOST,
  BACKEND_BROWSER_ROWS,
  BACKEND_RUNTIME_CALL_METHOD,
  BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_RUNTIME_JIRA_IMAGE_METHOD,
  BACKEND_RUNTIME_SUBSCRIBE_METHOD,
  BACKEND_RUNTIME_TERMINAL_INVOKE_METHOD,
  BACKEND_RUNTIME_TERMINAL_NOTIFY_METHOD,
  BackendRuntimeCleanupConnectionParamsSchema,
  BackendRuntimeTerminalInvokeParamsSchema,
  BackendRuntimeTerminalNotifyParamsSchema,
  type BackendCoreIpcHostSendChannel
} from '../../shared/backend/backend-runtime-contract'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BackendRuntimeControlInvokeParamsSchema,
  BackendRuntimeControlNotifyParamsSchema
} from '../../shared/backend/backend-control-lane'
import { setNetworkProxySettingsSource } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { setTeammateViewHost } from '../runtime/environments/teammate-view/teammate-view-channel'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../runtime/rpc/methods/eager-rpc-method-registry'
import { invokeHostUsageAnalytics } from '../usage/host-usage-analytics'
import { acquireProfileStateRuntimeAdmission } from '../persistence/profile-state/access/profile-state-access'
import type { Store } from '../persistence/loading-store/store'
import { BackendCoreProfileShutdown } from './core-profile-shutdown'
import type { BackendExposedCoreServices } from './core-runtime'
import { activateBackendRuntime } from './core-runtime-activation'
import { createBackendCoreIpcHost } from './backend-core-ipc-host'
import { BackendDocumentSenderLifecycle } from './backend-document-sender-lifecycle'
import { installBackendAgentStatusPublisher } from './backend-core-ipc-registration'
import { createBackendStatusBarVisibility } from './backend-limits-ipc-registration'
import { registerBackendIpcRows } from './backend-ipc-rows'
import { createBackendHostCalls, sendBackendHostPush } from './backend-window-broadcast'
import { installBackendJiraBridge, readBackendJiraImage } from './backend-jira-bridge'
import { BACKEND_RUNTIME_MEDIA_PREVIEW_METHOD } from '../media/backend-media-preview-reader'
import { createBackendTerminalIpcHost } from './backend-terminal-ipc-host'
import { receiveBrowserViewerMessage } from './backend-browser-screencast'
import { attachBackendBrowserRows, type BrowserPageRow } from './backend-browser-rows'
import { answerBrowserHostQuestion } from './backend-browser-host'
import type { RuntimeBrowserCommandHost } from '../runtime/browser/commands/browser-command-contracts'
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
  // Main skips its foundation when the backend owns the core: its WSL steps run at the store load.
  setDesktopCoreWslStartup(createBackendWslStartup(config.paths.userData, progress))
  // Retain profile-state runtime admission until after Store writers stop (cleanups run in reverse).
  const profileAdmission = acquireProfileStateRuntimeAdmission(config.paths.userData)
  registerCleanup(() => profileAdmission.release())
  const { callHost, notifyHost, browsers } = createBackendHostCalls(
    control,
    abortSignal,
    registerCleanup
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
  const terminalIpcHost = createBackendTerminalIpcHost(
    createBackendNoticeSurface(notifyHost, (signal) =>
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
  const openWindow = async (target: 'background' | 'pairing', environmentId?: string) =>
    (await callHost({ op: 'mobile', action: { kind: 'open', target, environmentId } })) === true
  setBackgroundWindowOpener(() => openWindow('background'))
  setMobilePairingUiOpener((environmentId) => openWindow('pairing', environmentId))
  registerCleanup(() => {
    setBackgroundWindowOpener(null)
    setMobilePairingUiOpener(null)
  })
  const backendBrowser = prepareDesktopBackendBrowserHost(registerCleanup)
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
  const placementHost = backendPlacementHost(control, abortSignal)
  const hostedBrowser = createHostedBrowserSockets(
    config.paths.userData,
    control,
    placementHost.closeHost
  )
  registerCleanup(hostedBrowser.dispose)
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
  await activateBackendRuntime(
    {
      userDataPath: config.paths.userData,
      supervised: true,
      initializeHomeWorkspace: true,
      desktopProfile: true,
      callPluginDesktop: (action, signal) =>
        control.call(
          BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
          { op: 'plugin', action },
          signal ? AbortSignal.any([signal, abortSignal]) : abortSignal
        ),
      windowRestoresTerminals: config.windowRestoresTerminals,
      pluginShortcuts: config.pluginShortcuts,
      elevatedTerminalRestart:
        process.platform === 'win32' && config.restartElevatedTerminals
          ? {
              signal: abortSignal,
              confirm: async () =>
                (await callHost({ op: 'confirmElevatedRestart' })) === true && !abortSignal.aborted
            }
          : undefined,
      onRuntimeRpcStartFailure(failure) {
        void notifyHost({ op: 'runtimeRpcStartFailure', ...failure })
      },
      installMobileListeners(rpc) {
        rpc.setOnPairedDevicesChanged(() => void hostSend(null, 'mobile:devicesChanged', []))
        rpc.setOnDesktopPairingNotification(
          (notification) =>
            void notifyHost({ op: 'mobile', action: { kind: 'pairing', notification } })
        )
        rpc.setOnUnpairedDeviceAuthFailure(
          () => void notifyHost({ op: 'mobile', action: { kind: 'refused' } })
        )
      },
      publishRelayStatus(status, cellUrl, clockOffsetMs) {
        void notifyHost({
          op: 'mobile',
          action: { kind: 'status', status, cellUrl, clockOffsetMs }
        })
      },
      relayNetwork: () => httpClient?.relayNetwork,
      browsers,
      desktopPairing: createDesktopPairing(placementHost, hostedBrowser),
      desktopTerminal: terminalIpcHost.desktopTerminal,
      options: { noPairing: true },
      agentHookEnv: config.isPackaged ? 'production' : 'development',
      ...(config.agentHookEndpointNamespace
        ? { agentHookEndpointNamespace: config.agentHookEndpointNamespace }
        : {}),
      statusBarVisibility: statusBarVisibility.source,
      installDesktopAgentStatusPublisher: (runtime, agentHookServer, registerCleanup) =>
        installBackendAgentStatusPublisher({ runtime, agentHookServer, hostSend, registerCleanup }),
      startDesktopConnections: (runtime, store, connectorLifetime) => {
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
      helperRuntime: createBackendBunRuntime((path, held) => {
        void notifyHost({ op: 'bunAotRuntime', path, held })
      }),
      prepareCliLauncher: async () => {},
      prepareSecrets: async () => {
        await prepareDesktopBackendSecrets(
          (method, params, signal) => control.call(method, params, signal),
          abortSignal
        )
      },
      prepareFirstRunEducation: async (store, profileStateAuthority) => {
        registerCleanup(installCookieLimitReader(control, abortSignal))
        backendBrowser.bindStore(store)
        setNetworkProxySettingsSource(() => store.getSettings())
        registerCleanup(() => setNetworkProxySettingsSource(null))
        httpClient = installBackendHttpClient(store, callHost, args.desktopRequest, abortSignal)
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
  if (!activatedRuntime || !activatedStore || !activatedServices) {
    throw new Error('Backend runtime activation did not expose runtime.')
  }
  const runtime = activatedRuntime
  const updateBrowserRows = attachBackendBrowserRows(runtime, liveBrowserPages)
  registerCleanup(() => setBrowserHostClientProfileResolver(null))
  const store = activatedStore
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
  const dispatcher = new RpcDispatcher({ runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
  setTeammateViewHost({ runtime, dispatcher })
  registerCleanup(() => setTeammateViewHost(null))
  const terminalDirect = previews.withPty(terminalIpcHost.direct)
  registerCleanup(() => documentLifecycle.dispose())

  return {
    terminal: withServerStreams(terminalDirect, documentLifecycle, runtime, store, callHost),
    async invokeControl(method, params, signal, binding) {
      if (method === HOSTED_BROWSER) {
        return hostedBrowser.invoke(params, signal)
      }
      if (method === BACKEND_BROWSER_VIEWER) {
        return receiveBrowserViewerMessage(params)
      }
      if (method === BACKEND_BROWSER_ROWS) {
        return updateBrowserRows(params)
      }
      if (method === BACKEND_BROWSER_HOST && browserHost) {
        return answerBrowserHostQuestion(browserHost, params)
      }
      if (
        method === BACKEND_DOCUMENT_OPEN ||
        method === BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD
      ) {
        const { senderId, connectionId } = BackendRuntimeCleanupConnectionParamsSchema.parse(params)
        if (method === BACKEND_DOCUMENT_OPEN && senderId) {
          documentLifecycle.open(senderId, connectionId)
        } else {
          runtime.cleanupSubscriptionsForConnection(connectionId)
          if (senderId) {
            documentLifecycle.close(senderId, connectionId)
          }
        }
        return null
      }
      if (method === SERVER_CALL) {
        return invokeServerCall(config.paths.userData, control, params, signal)
      }
      params = documentLifecycle.authorize(params)
      if (method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD) {
        return dispatchBackendCoreInvoke(
          coreIpcHost,
          documentLifecycle,
          args.incarnation,
          params,
          signal,
          binding
        )
      }
      if (method === BACKEND_RUNTIME_CONTROL_INVOKE_METHOD) {
        const invoke = BackendRuntimeControlInvokeParamsSchema.parse(params)
        return coreIpcHost.invoke(invoke, signal)
      }
      if (method === BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD) {
        const notify = BackendRuntimeControlNotifyParamsSchema.parse(params)
        coreIpcHost.notify(notify)
        return null
      }
      if (method === PLUGIN_DESKTOP_METHOD) {
        const plugins = activatedServices?.plugins
        return plugins?.desktop.receive(
          plugins.pluginService,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only main can call this control method.
          params as PluginDesktopRequest,
          signal
        )
      }
      if (method === BACKEND_RUNTIME_JIRA_IMAGE_METHOD) {
        return readBackendJiraImage(params, signal)
      }
      if (method === BACKEND_RUNTIME_MEDIA_PREVIEW_METHOD) {
        const { readBackendMediaPreviewRange } =
          await import('../media/backend-media-preview-server')
        return readBackendMediaPreviewRange(params, signal)
      }
      if (method === BACKEND_RUNTIME_TERMINAL_INVOKE_METHOD) {
        const invoke = BackendRuntimeTerminalInvokeParamsSchema.parse(params)
        return terminalIpcHost.invoke(invoke, signal)
      }
      if (method === BACKEND_RUNTIME_TERMINAL_NOTIFY_METHOD) {
        const notify = BackendRuntimeTerminalNotifyParamsSchema.parse(params)
        terminalIpcHost.notify(notify)
        return null
      }
      if (method === BACKEND_RUNTIME_CALL_METHOD || method === BACKEND_RUNTIME_SUBSCRIBE_METHOD) {
        return dispatchDesktopRuntime(dispatcher, control, method, params, signal)
      }
      if (method === BACKEND_PUBLIC_USAGE_METHOD) {
        return invokeHostUsageAnalytics(UsageCallParams.parse(params))
      }
      return invokeHostUsageAnalytics({ method, params })
    },
    async invokeDocument(binding, method, params, signal) {
      if (method === BACKEND_RUNTIME_CALL_METHOD || method === BACKEND_RUNTIME_SUBSCRIBE_METHOD) {
        const delivery = documentLifecycle.delivery(binding)
        if (!delivery) {
          throw new Error('The document has ended.')
        }
        return dispatchDesktopRuntime(dispatcher, control, method, params, signal, delivery)
      }
      return invokeHostUsageAnalytics({ method, params })
    }
  }
}
