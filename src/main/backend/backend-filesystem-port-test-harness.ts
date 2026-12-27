import { MessageChannel, type MessagePort } from 'node:worker_threads'
import {
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BackendRuntimeControlNotifyParamsSchema
} from '../../shared/backend/backend-control-lane'
import { BackendPortRpc, type BackendPort } from '../../shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BackendRuntimeCleanupConnectionParamsSchema,
  BackendRuntimeCoreIpcHostParamsSchema,
  BackendRuntimeCoreIpcInvokeParamsSchema,
  type BackendCoreIpcHostSendChannel,
  type BackendRuntimeCoreIpcHostParams
} from '../../shared/backend/backend-runtime-contract'
import type { Store } from '../persistence/loading-store/store'
import type { BackendCoreIpcHost, createBackendCoreIpcHost } from './backend-core-ipc-host'
import type { registerBackendFilesystemIpcHandlers } from './backend-filesystem-ipc-registration'

const wrapPort = (port: MessagePort): BackendPort => ({
  postMessage: (msg) => port.postMessage(msg),
  onMessage: (fn) => (port.on('message', fn), () => port.off('message', fn)),
  onClose: (fn) => (port.on('close', fn), () => port.off('close', fn)),
  close: () => port.close()
})

export type BackendFilesystemPortSetupContext = {
  registrar: BackendCoreIpcHost['registrar']
  hostSend: (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[]
  ) => Promise<void>
  callHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
}

/** Wires a real MessageChannel + BackendPortRpc pair around backend filesystem/Git IPC handlers. */
export function connectBackendFilesystemPorts(options: {
  createHost: typeof createBackendCoreIpcHost
  registerHandlers: typeof registerBackendFilesystemIpcHandlers
  store: Store
  setup?: (ctx: BackendFilesystemPortSetupContext) => (() => void | Promise<void>) | void
  onHostAction?: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
}) {
  const { port1, port2 } = new MessageChannel()
  const coreIpcHost = options.createHost({ sendToRenderer: () => {} })
  const registered = new Set<string>()
  const hostActions: BackendRuntimeCoreIpcHostParams[] = []
  const mainNotifies: { channel: string; args: unknown[] }[] = []
  let backendRpc!: BackendPortRpc
  const callHost = (params: BackendRuntimeCoreIpcHostParams) =>
    backendRpc.call(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, params, new AbortController().signal)
  const hostSend: BackendFilesystemPortSetupContext['hostSend'] = (senderId, channel, args) =>
    callHost({ op: 'send', senderId, channel, args }).then(() => {})
  const registrar: BackendCoreIpcHost['registrar'] = {
    ...coreIpcHost.registrar,
    handle: (ch, fn) => (registered.add(ch), coreIpcHost.registrar.handle(ch, fn))
  }
  const disposeSetup = options.setup?.({ registrar, hostSend, callHost })
  const disposeFs = options.registerHandlers({ registrar, store: options.store })
  backendRpc = new BackendPortRpc(wrapPort(port2), 'test-backend', async (method, params, sig) => {
    if (method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD) {
      return coreIpcHost.invoke(BackendRuntimeCoreIpcInvokeParamsSchema.parse(params), sig)
    }
    if (method === BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD) {
      const notify = BackendRuntimeControlNotifyParamsSchema.parse(params)
      mainNotifies.push({ channel: notify.channel, args: notify.args })
      return (coreIpcHost.notify(notify), null)
    }
    if (method === BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD) {
      const { senderId } = BackendRuntimeCleanupConnectionParamsSchema.parse(params)
      if (senderId !== undefined) {
        coreIpcHost.cleanupSender(senderId)
      }
      return null
    }
    throw new Error(`Unexpected method: ${method}`)
  })
  const mainRpc = new BackendPortRpc(wrapPort(port1), 'test-main', async (method, params) => {
    if (method !== BACKEND_RUNTIME_CORE_IPC_HOST_METHOD) {
      throw new Error(`Unexpected: ${method}`)
    }
    const parsed = BackendRuntimeCoreIpcHostParamsSchema.parse(params)
    hostActions.push(parsed)
    return options.onHostAction ? options.onHostAction(parsed) : null
  })
  const call = (method: string, params: unknown) =>
    mainRpc.call(method, params, new AbortController().signal)
  return {
    mainRpc,
    registered,
    hostActions,
    mainNotifies,
    disposeFs,
    invoke: (channel: string, senderId: number, args: unknown[]) =>
      call(BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD, { channel, args, senderId }),
    cleanupSender: (senderId: number) =>
      call(BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD, {
        connectionId: `desktop-renderer:${senderId}:1`,
        senderId
      }),
    async close() {
      await disposeSetup?.()
      await disposeFs()
      coreIpcHost.dispose()
      mainRpc.close()
      backendRpc.close()
    }
  }
}
