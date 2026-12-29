import {
  PLUGIN_DESKTOP_METHOD,
  type PluginDesktopRequest
} from '../plugins/plugin-desktop-snapshot'
import {
  dispatchBackendCoreInvoke,
  dispatchDesktopRuntime
} from './backend-desktop-runtime-dispatch'
import {
  BACKEND_PUBLIC_USAGE_METHOD,
  UsageCallParams
} from '../../shared/backend/backend-service-contract'
import {
  BACKEND_RUNTIME_CALL_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_RUNTIME_JIRA_IMAGE_METHOD,
  BACKEND_RUNTIME_SUBSCRIBE_METHOD,
  BACKEND_RUNTIME_TERMINAL_INVOKE_METHOD,
  BACKEND_RUNTIME_TERMINAL_NOTIFY_METHOD,
  BackendRuntimeTerminalInvokeParamsSchema,
  BackendRuntimeTerminalNotifyParamsSchema
} from '../../shared/backend/backend-runtime-contract'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BackendRuntimeControlInvokeParamsSchema,
  BackendRuntimeControlNotifyParamsSchema
} from '../../shared/backend/backend-control-lane'
import { invokeHostUsageAnalytics } from '../usage/host-usage-analytics'
import { readBackendJiraImage } from './backend-jira-bridge'
import { BACKEND_RUNTIME_MEDIA_PREVIEW_METHOD } from '../media/backend-media-preview-reader'
import type { DesktopBackendRuntimeHost } from './backend-runtime-host-contract'
import type { BackendCoreIpcHost } from './backend-core-ipc-host'
import type { BackendDocumentSenderLifecycle } from './backend-document-sender-lifecycle'
import type { createBackendTerminalIpcHost } from './backend-terminal-ipc-host'
import type { BackendExposedCoreServices } from './core-runtime'
import type { RpcDispatcher } from '../runtime/rpc/dispatcher'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'

export function createBackendControlDispatch({
  documentLifecycle,
  coreIpcHost,
  terminalIpcHost,
  activatedServices,
  incarnation,
  dispatcher,
  control
}: {
  documentLifecycle: BackendDocumentSenderLifecycle
  coreIpcHost: BackendCoreIpcHost
  terminalIpcHost: ReturnType<typeof createBackendTerminalIpcHost>
  activatedServices: BackendExposedCoreServices
  incarnation: string
  dispatcher: RpcDispatcher
  control: BackendPortRpc
}): DesktopBackendRuntimeHost['invokeControl'] {
  return async (method, params, signal, binding) => {
    params = documentLifecycle.authorize(params)
    if (method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD) {
      return dispatchBackendCoreInvoke(
        coreIpcHost,
        documentLifecycle,
        incarnation,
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
      const { readBackendMediaPreviewRange } = await import('../media/backend-media-preview-server')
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
  }
}
