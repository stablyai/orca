import type { DesktopAccountBrowsers } from '../orcad/orcad-orca-account'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { BackendServiceCleanup } from './service-composition'
import type { BackendRpcDispatch } from '#shared/backend/backend-port-rpc-limits'
import {
  BACKEND_CORE_IPC_HOST_SEND_CHANNELS,
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  DesktopMetricsSchema,
  type BackendRuntimeCoreIpcHostParams,
  type BackendCoreIpcHostSendChannel
} from '#shared/backend/backend-runtime-contract'
import { setAllWindowBroadcaster } from '../host/full-window-broadcast-port'

export type BackendHostSend = (
  senderId: number | null,
  channel: BackendCoreIpcHostSendChannel,
  args: unknown[],
  dispatch?: BackendRpcDispatch
) => Promise<void> | void

const ALLOWED_HOST_SEND_CHANNELS = new Set<string>(BACKEND_CORE_IPC_HOST_SEND_CHANNELS)
const warnedUnlistedHostPushChannels = new Set<string>()

export function isBackendHostSendChannel(
  channel: string
): channel is BackendCoreIpcHostSendChannel {
  return ALLOWED_HOST_SEND_CHANNELS.has(channel)
}

/** Sends a backend-to-renderer push when allow-listed, logging any unlisted channel once instead of dropping it silently. */
export function sendBackendHostPush(
  hostSend: BackendHostSend,
  senderId: number | null,
  channel: string,
  args: unknown[],
  dispatch?: BackendRpcDispatch
): Promise<void> | void {
  if (!isBackendHostSendChannel(channel)) {
    if (!warnedUnlistedHostPushChannels.has(channel)) {
      warnedUnlistedHostPushChannels.add(channel)
      console.warn(`[backend-ipc] Dropped unlisted host push channel: ${channel}`)
    }
    return
  }
  return hostSend(senderId, channel, args, dispatch)
}

/** Wires `broadcastToAllWindows` in the desktop backend for every allow-listed push channel. */
export function installBackendWindowBroadcast(hostSend: BackendHostSend): () => void {
  let disposed = false
  setAllWindowBroadcaster((channel, ...args) => {
    if (disposed) {
      return
    }
    void Promise.resolve(sendBackendHostPush(hostSend, null, channel, args)).catch(() => {})
  })
  return () => {
    if (disposed) {
      return
    }
    disposed = true
    setAllWindowBroadcaster(null)
  }
}

export function createBackendHostCalls(
  control: BackendPortRpc,
  abortSignal: AbortSignal,
  registerCleanup: (cleanup: BackendServiceCleanup) => void
) {
  const callHost = (
    params: BackendRuntimeCoreIpcHostParams,
    signal?: AbortSignal,
    dispatch?: BackendRpcDispatch
  ) =>
    control.call(
      BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
      params,
      signal ? AbortSignal.any([abortSignal, signal]) : abortSignal,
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
  const browsers: DesktopAccountBrowsers = {
    async openAccount(url, consoleOrigin) {
      await callHost({ op: 'openExternal', url, consoleOrigin })
    },
    async openSignIn(url) {
      await callHost({ op: 'openSignInPage', url })
    }
  }
  return { callHost, notifyHost, browsers }
}
