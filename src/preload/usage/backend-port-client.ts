import { ipcRenderer } from 'electron'
import { BackendPortRpc, type BackendPort } from '../../shared/backend/backend-port-rpc'
import {
  BACKEND_CONNECTION_CHANGED,
  BACKEND_STALL_REPORT
} from '../../shared/backend/backend-service-channels'
import type {
  BackendConnectionPurpose,
  BackendConnectionStatus,
  BackendConnectionListener
} from '../../shared/backend/backend-service-contract'
import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND } from '../../shared/backend/desktop-core-owner-switch'
import { acquireBackendPort } from '../backend/acquire-backend-port'

let connection: BackendPortRpc | undefined
let connecting:
  | {
      purpose: BackendConnectionPurpose
      promise: Promise<BackendPortRpc>
      resolve(client: BackendPortRpc): void
      reject(error: Error): void
      abort: AbortController
    }
  | undefined
const connectionListeners = new Set<BackendConnectionListener>()
let connected: boolean | undefined
let unavailable = false

function adaptRendererPort(port: MessagePort): BackendPort {
  return {
    postMessage: (message) => port.postMessage(message),
    onMessage(listener) {
      const receive = (event: MessageEvent): void => listener(event.data)
      port.addEventListener('message', receive)
      port.start()
      return () => port.removeEventListener('message', receive)
    },
    onClose(listener) {
      port.addEventListener('close', listener)
      return () => port.removeEventListener('close', listener)
    },
    close: () => port.close()
  }
}

function publishConnection(next: boolean): void {
  if (next) {
    unavailable = false
  }
  if (connected === next) {
    return
  }
  connected = next
  if (!next) {
    const previous = connection
    connection = undefined
    const pending = connecting
    connecting = undefined
    previous?.close()
    const disconnected = new Error('Usage disconnected. Try again after it reconnects.')
    pending?.abort.abort(disconnected)
    pending?.reject(disconnected)
  }
  for (const listener of connectionListeners) {
    listener(next)
  }
}

function runAttempt(
  entry: NonNullable<typeof connecting>,
  purpose: BackendConnectionPurpose
): void {
  const abort = new AbortController()
  entry.purpose = purpose
  entry.abort = abort
  void acquireBackendPort({
    ipc: ipcRenderer,
    purpose,
    signal: abort.signal
  }).then(
    ({ port, incarnation }) => {
      if (connecting !== entry || entry.abort !== abort) {
        port.close()
        return
      }
      const previous = connection
      connection = undefined
      previous?.close()
      const client = new BackendPortRpc(
        adaptRendererPort(port),
        'renderer',
        async () => {
          throw new Error('Renderer capabilities are not available on this port.')
        },
        () => {
          if (connection === client) {
            publishConnection(false)
          }
        },
        incarnation,
        ORCA_DESKTOP_CORE_OWNER_IS_BACKEND
          ? {
              stallTimeoutMs: 30_000,
              probeTimeoutMs: 5_000,
              onStall: () => ipcRenderer.send(BACKEND_STALL_REPORT)
            }
          : undefined
      )
      connection = client
      connecting = undefined
      entry.resolve(client)
      publishConnection(true)
    },
    (error: unknown) => {
      if (connecting !== entry || entry.abort !== abort) {
        return
      }
      connecting = undefined
      entry.reject(error instanceof Error ? error : new Error(String(error)))
    }
  )
}

function connect(purpose: BackendConnectionPurpose = 'demand'): Promise<BackendPortRpc> {
  if (connection) {
    return Promise.resolve(connection)
  }
  if (connecting) {
    if (purpose === 'demand' && connecting.purpose === 'recovery') {
      const previousAbort = connecting.abort
      runAttempt(connecting, purpose)
      previousAbort.abort()
    }
    return connecting.promise
  }
  let resolve!: (client: BackendPortRpc) => void
  let reject!: (error: Error) => void
  const promise = new Promise<BackendPortRpc>((res, rej) => {
    resolve = res
    reject = rej
  })
  const entry = {
    purpose,
    promise,
    resolve,
    reject,
    abort: new AbortController()
  }
  connecting = entry
  runAttempt(entry, purpose)
  return promise
}

ipcRenderer.on(BACKEND_CONNECTION_CHANGED, (_event, state: BackendConnectionStatus) => {
  publishConnection(state.connected)
  if (!state.connected && state.unavailable && !unavailable) {
    unavailable = true
    for (const listener of connectionListeners) {
      listener(false, { unavailable: true })
    }
  }
})

export const backendUsageTransport = {
  onConnectionChanged(listener: BackendConnectionListener): () => void {
    connectionListeners.add(listener)
    listener(connected ?? false, { initial: true, unavailable })
    return () => {
      connectionListeners.delete(listener)
    }
  },
  invoke: async (
    method: string,
    params?: unknown,
    purpose?: BackendConnectionPurpose
  ): Promise<unknown> => (await connect(purpose)).call(method, params)
}
