import { ipcRenderer, type IpcRenderer } from 'electron'
import {
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  coreIpcError,
  isDocumentInvokeChannel,
  isDocumentNotifyChannel,
  isDocumentPushChannel,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD
} from '#shared/backend/backend-document-ipc'
import {
  BACKEND_PORT_REQUEST,
  backendRoleMessages
} from '#shared/backend/backend-service-constants'
import { subscribeToIpc } from './subscribe-to-ipc'
import { callDocument, documentIpcEnabled, onStream } from '../usage/backend-port-client'

function invokeError(channel: string, error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error)
  const prefix = `Error invoking remote method '${BACKEND_PORT_REQUEST}': Error: `
  const reason = message.startsWith(prefix) ? message.slice(prefix.length) : message
  const disconnected =
    reason === 'Usage is unavailable. Try refreshing the usage view.' ||
    reason === 'Usage disconnected. Try again after it reconnects.'
  const cause = coreIpcError(
    new Error(disconnected ? backendRoleMessages('runtime').disconnected : reason)
  )
  return new Error(`Error invoking remote method '${channel}': ${String(cause)}`)
}

// Exported for the speech bridge to transfer its audio port with the dictation start call.
export function invokeDocument(
  channel: string,
  args: unknown[],
  transfer?: MessagePort
): Promise<unknown> {
  return callDocument(
    BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
    { channel, args },
    undefined,
    transfer
  ).catch((error: unknown) => {
    throw invokeError(channel, error)
  })
}

export const coreIpc: Pick<IpcRenderer, 'invoke' | 'send' | 'on'> = documentIpcEnabled
  ? {
      invoke(channel, ...args) {
        if (!isDocumentInvokeChannel(channel)) {
          return ipcRenderer.invoke(channel, ...args)
        }
        return invokeDocument(channel, args)
      },
      send(channel, ...args) {
        if (!isDocumentNotifyChannel(channel)) {
          return ipcRenderer.send(channel, ...args)
        }
        void callDocument(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, { channel, args }).catch(() => {})
      },
      on: ipcRenderer.on.bind(ipcRenderer)
    }
  : ipcRenderer

export function subscribeCore<T>(channel: string, callback: (payload: T) => void): () => void {
  const offMain = subscribeToIpc(channel, (_event, payload: T) => callback(payload))
  if (!documentIpcEnabled || !isDocumentPushChannel(channel)) {
    return offMain
  }
  const offPort = onStream(channel, (args) => {
    if (Array.isArray(args)) {
      callback(args[0])
    }
  })
  return () => {
    offPort()
    offMain()
  }
}
