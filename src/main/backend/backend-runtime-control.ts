import { BrowserClientAutomationMethod } from '#shared/browser/client-hosting/browser-client-automation-protocol'
import type { HostedAutomation } from './backend-browser-commands'
import { hostedAutomationId } from '../runtime/browser/client-pages/hosted-automation-id'
import { HOSTED_BROWSER } from '#shared/backend/backend-hosted-browser'
import { SERVER_CALL } from '#shared/backend/backend-server-calls'
import { invokeServerCall } from './backend-server-calls'
import {
  PLUGIN_DESKTOP_METHOD,
  type PluginDesktopRequest
} from '../plugins/plugin-desktop-snapshot'
import type { BackendExposedCoreServices } from './core-runtime'
import type { Store } from '../persistence/loading-store/store'
import { savedTabsSaveResult } from './backend-saved-browser-tabs'
import { BACKEND_EMULATOR_INVOKES } from '#shared/backend/backend-emulator-ipc-channels'
import { dispatchDesktopRuntime } from './backend-desktop-runtime-dispatch'
import {
  BACKEND_DOCUMENT_OPEN,
  BACKEND_MAIN_WINDOW_LOADED,
  BACKEND_PROFILE_OWNER
} from '#shared/backend/backend-service-constants'
import type { BackendDocumentOperation } from './backend-document-peers'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import {
  BACKEND_PUBLIC_USAGE_METHOD,
  UsageCallParams,
  type BackendDocumentBinding
} from '#shared/backend/backend-service-contract'
import {
  BACKEND_BROWSER_VIEWER,
  BACKEND_BROWSER_HOST,
  BACKEND_BROWSER_ROWS,
  BACKEND_RUNTIME_CALL_METHOD,
  BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_RUNTIME_JIRA_IMAGE_METHOD,
  BACKEND_RUNTIME_SUBSCRIBE_METHOD,
  BACKEND_RUNTIME_TERMINAL_INVOKE_METHOD,
  BACKEND_RUNTIME_TERMINAL_NOTIFY_METHOD,
  BackendRuntimeCleanupConnectionParamsSchema,
  BackendRuntimeCoreIpcInvokeParamsSchema,
  BackendRuntimeTerminalInvokeParamsSchema,
  BackendRuntimeTerminalNotifyParamsSchema
} from '#shared/backend/backend-runtime-contract'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BackendRuntimeControlInvokeParamsSchema,
  BackendRuntimeControlNotifyParamsSchema
} from '#shared/backend/backend-control-lane'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { invokeHostUsageAnalytics } from '../usage/host-usage-analytics'
import type { BackendCoreIpcHost } from './backend-core-ipc-host'
import type { BackendDocumentSenderLifecycle } from './backend-document-sender-lifecycle'
import { readBackendJiraImage } from './backend-jira-bridge'
import { BACKEND_RUNTIME_MEDIA_PREVIEW_METHOD } from '../media/backend-media-preview-reader'
import type { BackendTerminalIpcHost } from './backend-terminal-ipc-host'
import { receiveBrowserViewerMessage } from './backend-browser-screencast'
import { answerBrowserHostQuestion } from './backend-browser-host'
import type { RuntimeBrowserCommandHost } from '../runtime/browser/commands/browser-command-contracts'
import type { BackendTelemetryHost } from './backend-telemetry-host'

export function createBackendRuntimeControl(args: {
  incarnation: string
  userDataPath: string
  plugins: BackendExposedCoreServices['plugins']
  control: BackendPortRpc
  store: Store
  runtime: OrcaRuntimeService
  coreIpcHost: BackendCoreIpcHost
  terminalIpcHost: BackendTerminalIpcHost
  documentLifecycle: BackendDocumentSenderLifecycle
  dispatcher: RpcDispatcher
  upkeep: { start: () => void }
  hostedBrowser: { invoke: (params: unknown, signal: AbortSignal) => Promise<unknown> }
  updateBrowserRows: (params: unknown) => Promise<null>
  browserHost?: RuntimeBrowserCommandHost
  backendTelemetry?: BackendTelemetryHost
}): {
  invokeControl(
    method: string,
    params: unknown,
    signal: AbortSignal,
    binding?: BackendDocumentBinding,
    ports?: Electron.MessagePortMain[]
  ): Promise<unknown>
  invokeDocument: BackendDocumentOperation
} {
  const {
    control,
    store,
    runtime,
    coreIpcHost,
    terminalIpcHost,
    documentLifecycle,
    dispatcher,
    upkeep,
    updateBrowserRows,
    browserHost,
    backendTelemetry
  } = args

  return {
    async invokeControl(method, params, signal, binding, ports) {
      if (method === HOSTED_BROWSER) {
        if (params && typeof params === 'object' && 'op' in params && params.op === 'automation') {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the desktop control port submits the caller and page selected by the automation runtime.
          const { id, method, args, caller } = params as HostedAutomation
          return hostedAutomationId.run(id, () =>
            dispatcher.dispatch(
              {
                id,
                method: BrowserClientAutomationMethod.parse(method),
                params: args,
                authToken: 'local-browser-client-automation'
              },
              { signal, caller }
            )
          )
        }
        return args.hostedBrowser.invoke(params, signal)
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
          runtime.parts.events.subscriptions.cleanupForConnection(connectionId)
          if (senderId) {
            documentLifecycle.close(senderId, connectionId)
          }
        }
        return null
      }
      if (method === SERVER_CALL) {
        return invokeServerCall(args.userDataPath, control, params, signal, args.incarnation)
      }
      if (method === BACKEND_PROFILE_OWNER) {
        backendTelemetry?.onProfileOwnerChanged(params)
        return null
      }
      if (method === BACKEND_MAIN_WINDOW_LOADED) {
        backendTelemetry?.onMainWindowLoaded()
        upkeep.start()
        return null
      }
      params = documentLifecycle.authorize(params)
      if (method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD) {
        const invoke = BackendRuntimeCoreIpcInvokeParamsSchema.parse(params)
        if (
          process.parentPort &&
          (BACKEND_EMULATOR_INVOKES.some((channel) => channel === invoke.channel) ||
            isDictationChannel(invoke.channel))
        ) {
          const owner = binding && documentLifecycle.deviceSender(binding)
          if (
            !owner ||
            ((invoke.channel === 'speech:startDictation' ||
              invoke.channel === 'speech:replaceAudio') &&
              ports?.length !== 1) ||
            invoke.channel === 'speech:feedAudio'
          ) {
            throw new Error('The document has ended.')
          }
          return coreIpcHost.invoke(invoke, signal, owner, ports)
        }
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
        const { channel, args } = invoke
        if (
          channel === 'session:set' ||
          channel === 'session:patch' ||
          channel === 'session:patch-entries'
        ) {
          const result = await coreIpcHost.invoke(invoke, signal)
          return savedTabsSaveResult(store, result, typeof args[1] === 'string' ? args[1] : null)
        }
        return coreIpcHost.invoke(invoke, signal)
      }
      if (method === BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD) {
        const notify = BackendRuntimeControlNotifyParamsSchema.parse(params)
        coreIpcHost.notify(notify)
        return null
      }
      if (method === PLUGIN_DESKTOP_METHOD) {
        const { plugins } = args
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

function isDictationChannel(channel: string): boolean {
  return (
    channel === 'speech:startDictation' ||
    channel === 'speech:replaceAudio' ||
    channel === 'speech:stopDictation' ||
    channel === 'speech:cancelDictation' ||
    channel === 'speech:feedAudio'
  )
}
