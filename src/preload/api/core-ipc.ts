import { ipcRenderer, type IpcRenderer } from 'electron'
import {
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  coreIpcError,
  isDocumentInvokeChannel
} from '#shared/backend/backend-document-ipc'
import {
  BACKEND_PORT_REQUEST,
  backendRoleMessages
} from '#shared/backend/backend-service-constants'
import { callDocument, documentIpcEnabled } from '../usage/backend-port-client'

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

export const coreIpc: Pick<IpcRenderer, 'invoke' | 'send' | 'on'> = documentIpcEnabled
  ? {
      invoke(channel, ...args) {
        if (!isDocumentInvokeChannel(channel)) {
          return ipcRenderer.invoke(channel, ...args)
        }
        return callDocument(BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD, { channel, args }).catch(
          (error: unknown) => {
            throw invokeError(channel, error)
          }
        )
      },
      send: ipcRenderer.send.bind(ipcRenderer),
      on: ipcRenderer.on.bind(ipcRenderer)
    }
  : ipcRenderer
