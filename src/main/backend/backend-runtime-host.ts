import { createBackendNoticeSurface } from './backend-notifications'
import { startBackendSsh } from './backend-ssh-ipc-registration'
import {
  BACKEND_DOCUMENT_OPEN,
  BACKEND_MAIN_WINDOW_LOADED,
  BACKEND_PROFILE_OWNER
} from '#shared/backend/backend-service-constants'
import { installBackendHeavyWorkerHost } from '../host/backend-heavy-worker-host'
import {
  setBackgroundWindowOpener,
  setMobilePairingUiOpener
} from '../window/activation/background-window-open'
import { BackendTerminalPreview } from './backend-terminal-preview'
import { installBackendWindowsGitEnvironment } from './backend-catalog-ipc-registration'
import type { BackendDocumentOperation } from './backend-document-peers'
import type { BackendPortRpc } from '../../shared/backend/backend-port-rpc'
import {
  BACKEND_PUBLIC_USAGE_METHOD,
  UsageCallParams,
  type BackendBootstrap
} from '../../shared/backend/backend-service-contract'
import {
  BACKEND_BROWSER_HOST,
  BACKEND_BROWSER_ROWS,
  BACKEND_RUNTIME_CALL_METHOD,
  BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_RUNTIME_JIRA_IMAGE_METHOD,
  BACKEND_RUNTIME_STREAM_EVENT_METHOD,
  BACKEND_RUNTIME_SUBSCRIBE_METHOD,
  BACKEND_RUNTIME_TERMINAL_INVOKE_METHOD,
  BACKEND_RUNTIME_TERMINAL_NOTIFY_METHOD,
  BackendRuntimeCallParamsSchema,
  BackendRuntimeCleanupConnectionParamsSchema,
  BackendRuntimeCoreIpcInvokeParamsSchema,
  BackendRuntimeSubscribeParamsSchema,
  BackendRuntimeTerminalInvokeParamsSchema,
  BackendRuntimeTerminalNotifyParamsSchema,
  type BackendRuntimeCoreIpcHostParams,
  type BackendCoreIpcHostSendChannel
} from '../../shared/backend/backend-runtime-contract'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BackendRuntimeControlInvokeParamsSchema,
  BackendRuntimeControlNotifyParamsSchema
} from '../../shared/backend/backend-control-lane'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeRpcResponse } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { setNetworkProxySettingsSource } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import { desktopRuntimeDispatchOptions } from '../runtime/client/desktop-renderer-runtime-capabilities'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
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
import { registerBackendIpcRows } from './backend-ipc-rows'
import { sendBackendHostPush } from './backend-window-broadcast'
import { installBackendJiraBridge, readBackendJiraImage } from './backend-jira-bridge'
import { BACKEND_RUNTIME_MEDIA_PREVIEW_METHOD } from '../media/backend-media-preview-reader'
import { createBackendTerminalIpcHost } from './backend-terminal-ipc-host'
import type { BrowserTabLiveRowFields } from '../browser/guest-lifecycle/manager/browser-tab-live-row-fields'
import { attachBackendBrowserRows } from './backend-browser-rows'
import { answerBrowserHostQuestion } from './backend-browser-host'
import type { RuntimeBrowserCommandHost } from '../runtime/browser/commands/browser-command-contracts'
import { backendBrowserCommands } from './backend-browser-commands'
import { setRuntimeBrowserCommandsFactory } from '../runtime/browser/installation/runtime-browser-commands-factory'
import { prepareDesktopBackendBrowserHost } from './backend-browser-startup'
import { prepareDesktopBackendSecrets } from './desktop-backend-secret-store'
import type { BackendServiceCleanup } from './service-composition'
import { configureBackendWslHostsGate, createBackendWslStartup } from './backend-wsl-startup'
import { setDesktopCoreWslStartup } from '../orcad/profile-state/orcad-profile-state-startup'
import { startSkillTransactionRecovery } from '../skills/transaction-state/lazy-skill-transaction-startup-recovery'
import { adoptOrcaRootTraceAtEntry } from '../agent-hooks/installation/orca-root-trace'
import { prepareBackendFirstRunEducation } from '../startup/profile-startup/onboarding-settlement'
import { installBackendTelemetry, type BackendTelemetryHost } from './backend-telemetry-host'

export type DesktopBackendRuntimeHost = {
  terminal: ReturnType<typeof createBackendTerminalIpcHost>['direct']
  invokeControl(method: string, params: unknown, signal: AbortSignal): Promise<unknown>
  invokeDocument: BackendDocumentOperation
}

export async function startDesktopBackendRuntimeHost(args: {
  incarnation: string
  config: BackendBootstrap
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
  await configureBackendWslHostsGate(config)
  if (config.orcaRootTrace) {
    adoptOrcaRootTraceAtEntry(config.orcaRootTrace)
  }
  // Main skips its foundation when the backend owns the core: its WSL steps run at the store load.
  setDesktopCoreWslStartup(createBackendWslStartup(config.paths.userData, progress))
  // Retain profile-state runtime admission until after Store writers stop (cleanups run in reverse).
  const profileAdmission = acquireProfileStateRuntimeAdmission(config.paths.userData)
  registerCleanup(() => profileAdmission.release())
  const callHost = (params: BackendRuntimeCoreIpcHostParams) =>
    control.call(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, params, abortSignal)
  const notifyHost = async (params: BackendRuntimeCoreIpcHostParams): Promise<void> => {
    await callHost(params).catch(() => {})
  }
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
    args: unknown[]
  ) => {
    const documentId = senderId === null ? undefined : documentLifecycle.current(senderId)
    return notifyHost({ op: 'send', senderId, channel, args, documentId })
  }
  const coreIpcHost = createBackendCoreIpcHost({
    sendToRenderer: (senderId, channel, sendArgs) =>
      sendBackendHostPush(sendToDocument, senderId, channel, sendArgs)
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
  const openWindow = async (target: 'background' | 'pairing', environmentId?: string) =>
    (await callHost({ op: 'mobile', action: { kind: 'open', target, environmentId } })) === true
  setBackgroundWindowOpener(() => openWindow('background'))
  setMobilePairingUiOpener((environmentId) => openWindow('pairing', environmentId))
  registerCleanup(() => {
    setBackgroundWindowOpener(null)
    setMobilePairingUiOpener(null)
  })
  const backendBrowser = prepareDesktopBackendBrowserHost(registerCleanup)
  const liveBrowserPages = new Map<string, BrowserTabLiveRowFields>()
  let browserHost: RuntimeBrowserCommandHost | undefined
  setRuntimeBrowserCommandsFactory((host) => {
    browserHost = host
    return backendBrowserCommands(control, abortSignal, host, liveBrowserPages)
  })
  await activateBackendRuntime(
    {
      userDataPath: config.paths.userData,
      supervised: true,
      desktopProfile: true,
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
      openBrowser: async (url, consoleOrigin) => {
        await callHost({ op: 'openExternal', url, consoleOrigin })
      },
      hasSavedTabWindows: config.windowRestore?.records.some((record) => record.kind === 'tab'),
      desktopTerminal: terminalIpcHost.desktopTerminal,
      options: { noPairing: true },
      agentHookEnv: config.isPackaged ? 'production' : 'development',
      ...(config.agentHookEndpointNamespace
        ? { agentHookEndpointNamespace: config.agentHookEndpointNamespace }
        : {}),
      installDesktopAgentStatusPublisher: (runtime, agentHookServer, registerCleanup) =>
        installBackendAgentStatusPublisher({ runtime, agentHookServer, hostSend, registerCleanup }),
      startDesktopSsh: (runtime, store) =>
        startBackendSsh({
          abortSignal,
          runtime,
          store,
          coreIpcHost,
          hostSend,
          callHost,
          awaitAfterProfileSave
        }),
      prepareCliLauncher: async () => {},
      prepareSecrets: async () => {
        await prepareDesktopBackendSecrets(
          (method, params, signal) => control.call(method, params, signal),
          abortSignal
        )
      },
      prepareFirstRunEducation: async (store, startup, profileStateAuthority) => {
        backendBrowser.bindStore(store, startup)
        // First desktop callback after store load, before worktree recovery can launch Git.
        if (process.platform === 'win32') {
          registerCleanup(await installBackendWindowsGitEnvironment(store, config.isPackaged))
        }
        await prepareBackendFirstRunEducation(store, config)
        // Push saved proxy settings before telemetry or hooks can emit; main waits for this per backend run.
        const pushProxySettings = (settings: ReturnType<Store['getSettings']>): void => {
          void notifyHost({
            op: 'proxySettings',
            httpProxyUrl: settings.httpProxyUrl,
            httpProxyBypassRules: settings.httpProxyBypassRules
          })
        }
        pushProxySettings(store.getSettings())
        const unsubscribeProxySettings = store.onSettingsChanged?.((updates, next) => {
          if ('httpProxyUrl' in updates || 'httpProxyBypassRules' in updates) {
            pushProxySettings(next)
          }
        })
        registerCleanup(() => unsubscribeProxySettings?.())
        backendTelemetry = installBackendTelemetry({
          config,
          store,
          control,
          registerCleanup,
          profileStateAuthority
        })
      },
      getUsageTelemetry: () => backendTelemetry?.usageTelemetry,
      getAutomationTelemetryTick: () => backendTelemetry?.onAutomationTelemetryTick,
      startSkillTransactionRecovery: () => startSkillTransactionRecovery(config.paths.userData),
      onPersistenceSaveDelayChanged: (delayed) => {
        profileSaveDelayed = delayed
        void notifyHost({ op: 'profileSaveDelay', delayed })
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
  const store = activatedStore
  // Reseed initial or replacement save-delay state so a restarted backend clears stale delay banners.
  void notifyHost({ op: 'profileSaveDelay', delayed: profileSaveDelayed })
  setNetworkProxySettingsSource(() => store.getSettings())
  registerCleanup(() => setNetworkProxySettingsSource(null))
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
    registerCleanup,
    telemetry: backendTelemetry,
    awaitAfterProfileSave
  })
  const dispatcher = new RpcDispatcher({ runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
  const terminalDirect = previews.withPty(terminalIpcHost.direct)
  registerCleanup(() => documentLifecycle.dispose())

  return {
    terminal: {
      ...terminalDirect,
      onAdmit: (binding, send) => {
        if (documentLifecycle.admit(binding)) {
          terminalDirect.onAdmit(binding, send)
        }
      },
      onRetire: (binding, reason) => {
        terminalDirect.onRetire(binding, reason)
        documentLifecycle.retire(binding)
      }
    },
    async invokeControl(method, params, signal) {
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
          runtime.parts.events.subscriptions.cleanupForConnection(connectionId)
          if (senderId) {
            documentLifecycle.close(senderId, connectionId)
          }
        }
        return null
      }
      if (method === BACKEND_PROFILE_OWNER) {
        backendTelemetry?.onProfileOwnerChanged(params)
        return null
      }
      if (method === BACKEND_MAIN_WINDOW_LOADED) {
        backendTelemetry?.onMainWindowLoaded()
        return null
      }
      params = documentLifecycle.authorize(params)
      if (method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD) {
        const invoke = BackendRuntimeCoreIpcInvokeParamsSchema.parse(params)
        // Settings sends no owner. Quit Completely must never sweep a replacement backend.
        if (
          invoke.channel === 'pty:management:killAll' &&
          invoke.args.length &&
          invoke.args[0] !== args.incarnation
        ) {
          throw new Error('Backend changed during Quit Completely.')
        }
        return coreIpcHost.invoke(invoke, signal)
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
      if (method === BACKEND_RUNTIME_CALL_METHOD) {
        const rpc = BackendRuntimeCallParamsSchema.parse(params)
        return dispatcher.dispatch(
          {
            id: 'desktop-ipc',
            authToken: 'desktop-ipc',
            orchestrationContractVersion:
              rpc.orchestration?.contractVersion ?? ORCHESTRATION_CONTRACT_VERSION,
            orchestrationRequestId: rpc.orchestration?.requestId,
            method: rpc.method,
            params: rpc.params
          },
          {
            ...desktopRuntimeDispatchOptions(rpc.connectionId, signal, rpc.method),
            windowKey: rpc.windowKey
          }
        )
      }
      if (method === BACKEND_RUNTIME_SUBSCRIBE_METHOD) {
        const rpc = BackendRuntimeSubscribeParamsSchema.parse(params)
        let emittedError = false
        // Serialize per-subscription frames so bursts use at most 1 stream credit and never drop frames.
        let eventTail: Promise<void> = Promise.resolve()
        await dispatcher.dispatchStreamingObjects(
          {
            id: rpc.subscriptionId,
            authToken: 'desktop-ipc',
            method: rpc.method,
            params: rpc.params
          },
          (response: RuntimeRpcResponse<unknown>) => {
            if (!response.ok) {
              emittedError = true
            }
            eventTail = eventTail.then(async () => {
              if (signal.aborted) {
                return
              }
              try {
                await control.call(
                  BACKEND_RUNTIME_STREAM_EVENT_METHOD,
                  {
                    connectionId: rpc.connectionId,
                    subscriptionId: rpc.subscriptionId,
                    response
                  },
                  signal
                )
              } catch {}
            })
          },
          { ...desktopRuntimeDispatchOptions(rpc.connectionId, signal), windowKey: rpc.windowKey }
        )
        if (emittedError) {
          await eventTail
          return null
        }
        // Hold streaming calls open until cancelled so listener-installing dispatchers detect disconnects.
        if (!signal.aborted) {
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true })
          )
        }
        return null
      }
      if (method === BACKEND_PUBLIC_USAGE_METHOD) {
        return invokeHostUsageAnalytics(UsageCallParams.parse(params))
      }
      return invokeHostUsageAnalytics({ method, params })
    },
    async invokeDocument(_binding, method, params) {
      return invokeHostUsageAnalytics({ method, params })
    }
  }
}
