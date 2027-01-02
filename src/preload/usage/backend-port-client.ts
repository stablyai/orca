import { documentReceipts } from '../backend/document-receipts'
import {
  demuxBackendPort,
  isDirectMethod,
  type BackendStreamFrame
} from '#shared/backend/backend-terminal-port-contract'
import { ipcRenderer } from 'electron'
import { BackendPortRpcCore as BackendPortRpc } from '#shared/backend/backend-port-rpc-core'
import {
  BACKEND_CONNECTION_CHANGED,
  BACKEND_DOCUMENT_RPC_LIMITS,
  BACKEND_STALL_REPORT,
  type BackendConnectionPurpose,
  type BackendConnectionStatus,
  type BackendConnectionListener
} from '#shared/backend/backend-service-constants'
import {
  BACKEND_DOCUMENT_IPC_ARGUMENT,
  BACKEND_PREVIEW_ARGUMENT,
  ORCA_DESKTOP_CORE_OWNER_IS_BACKEND
} from '#shared/backend/desktop-core-owner-switch'
import { adaptRendererPort, acquireBackendPort } from '../backend/acquire-backend-port'

export const documentIpcEnabled =
  ORCA_DESKTOP_CORE_OWNER_IS_BACKEND && process.argv.includes(BACKEND_DOCUMENT_IPC_ARGUMENT)
export const serverPreviewEnabled =
  ORCA_DESKTOP_CORE_OWNER_IS_BACKEND && process.argv.includes(BACKEND_PREVIEW_ARGUMENT)
const credited = documentIpcEnabled || serverPreviewEnabled
let connection: BackendPortRpc | undefined
let transport: ReturnType<typeof demuxBackendPort> | undefined
let lastIncarnation: string | undefined
const replacedIncarnations = new Set<string>()
const portOpenListeners = new Set<(replacement: boolean, restarted: boolean) => void>()
const reconnectListeners = new Set<() => void>()
const streamListeners = new Map<string, Set<(payload: unknown) => void>>()
let connecting:
  | {
      purpose: BackendConnectionPurpose
      promise: Promise<BackendPortRpc>
      resolve(client: BackendPortRpc): void
      reject(error: Error): void
      abort: AbortController
      retryAfterConnected: boolean
    }
  | undefined
const connectionListeners = new Set<BackendConnectionListener>()
let connected: boolean | undefined
let unavailable = false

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
    transport = undefined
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
  entry.retryAfterConnected = false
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
      let received = false
      if (credited) {
        port.addEventListener(
          'message',
          () => {
            received = true
          },
          { once: true }
        )
      }
      const receipts = credited ? documentReceipts((frame) => next.sendStream(frame)) : undefined
      const next = demuxBackendPort(
        adaptRendererPort(port),
        'toRenderer',
        (frame) => {
          if (!ORCA_DESKTOP_CORE_OWNER_IS_BACKEND || connection !== client) {
            return false
          }
          client.notePeerActivity()
          try {
            dispatchStream(frame.c, frame.p)
          } finally {
            if (frame.bytes && connection === client) {
              receipts?.received(frame.bytes)
            }
          }
          return true
        },
        () => client.close()
      )
      const client = new BackendPortRpc(
        next,
        'renderer',
        async () => {
          throw new Error('Renderer capabilities are not available on this port.')
        },
        () => {
          receipts?.dispose()
          if (connection === client) {
            publishConnection(false)
            // A stopping backend closes new ports unread. Wait for main to announce its return.
            if (credited ? received : streamListeners.has('terminalPreview:data')) {
              void connect('recovery').catch(() => {})
            }
          }
        },
        incarnation,
        ORCA_DESKTOP_CORE_OWNER_IS_BACKEND
          ? {
              limits: BACKEND_DOCUMENT_RPC_LIMITS,
              stallTimeoutMs: 30_000,
              probeTimeoutMs: 5_000,
              onStall: () => ipcRenderer.send(BACKEND_STALL_REPORT)
            }
          : undefined
      )
      const replacement = lastIncarnation !== undefined
      const restarted = replacement && lastIncarnation !== incarnation
      if (restarted && lastIncarnation) {
        replacedIncarnations.add(lastIncarnation)
      }
      lastIncarnation = incarnation
      transport = next
      connection = client
      connecting = undefined
      entry.resolve(client)
      portOpenListeners.forEach((listener) => listener(replacement, restarted))
      publishConnection(true)
      if (restarted) {
        reconnectListeners.forEach((listener) => listener())
      }
    },
    (error: unknown) => {
      if (connecting !== entry || entry.abort !== abort) {
        return
      }
      if (entry.retryAfterConnected) {
        runAttempt(entry, entry.purpose)
        return
      }
      connecting = undefined
      entry.reject(error instanceof Error ? error : new Error(String(error)))
    }
  )
}

function connect(
  purpose: BackendConnectionPurpose = documentIpcEnabled ? 'recovery' : 'demand'
): Promise<BackendPortRpc> {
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
    abort: new AbortController(),
    retryAfterConnected: false
  }
  connecting = entry
  runAttempt(entry, purpose)
  return promise
}

ipcRenderer.on(BACKEND_CONNECTION_CHANGED, (_event, state: BackendConnectionStatus) => {
  publishConnection(state.connected)
  if (documentIpcEnabled && state.connected && connecting) {
    connecting.retryAfterConnected = true
  }
  if (state.connected && (streamListeners.size || (credited && lastIncarnation)) && !connection) {
    void connect().catch(() => {})
  }
  if (!state.connected && state.unavailable && !unavailable) {
    unavailable = true
    for (const listener of connectionListeners) {
      listener(false, { unavailable: true })
    }
  }
})

export async function ensureDocumentPort(): Promise<void> {
  const client = await connect('demand')
  if (client !== connection) {
    throw new Error('Terminal delivery is disconnected.')
  }
}

export function invokeDirect(method: string, params?: unknown): Promise<unknown> {
  if (!ORCA_DESKTOP_CORE_OWNER_IS_BACKEND || !isDirectMethod(method)) {
    return Promise.reject(new Error('This operation is not available to Orca windows.'))
  }
  if (!connection && method === 'terminalPreview:fit') {
    return Promise.resolve(null)
  }
  if (!connection && method === 'terminalPreview:input') {
    return Promise.resolve(false)
  }
  // A watchdog tick may be the only demand after port loss. Reconnect without carrying old totals.
  if (!connection && method === 'pty:reportRendererDeliveryState') {
    void connect().catch(() => {})
    return Promise.reject(new Error('Terminal delivery is disconnected.'))
  }
  return callDocument(method, params)
}

export function callDocument(
  method: string,
  params: unknown,
  signal?: AbortSignal,
  transfer?: MessagePort
): Promise<unknown> {
  const call = (client: BackendPortRpc) =>
    client.call(
      method,
      params,
      signal,
      transfer ? { transfer } : signal ? { idleExempt: true } : undefined
    )
  return connection ? call(connection) : connect().then(call)
}

// Queue behind a pending connect on the same port, never behind its snapshot reply.
export function unsubscribePreview(ptyId: string): Promise<void> {
  return unsubscribeStream({ t: 'tp', c: 'terminalPreview:unsubscribe', p: { ptyId } })
}

export function unsubscribeStream(frame: BackendStreamFrame): Promise<void> {
  const send = (): void => {
    sendStream(frame)
  }
  if (connecting) {
    return connecting.promise.then(
      (client) => {
        if (client === connection) {
          send()
        }
      },
      () => {}
    ) // A failed acquisition has no subscription to retire.
  }
  send()
  return Promise.resolve()
}

export function sendStream(frame: BackendStreamFrame): boolean {
  if (!ORCA_DESKTOP_CORE_OWNER_IS_BACKEND || !transport) {
    return false
  }
  return transport.sendStream(frame)
}

/** The backend run this document's port last opened to. */
export function backendRun(): string | undefined {
  return lastIncarnation
}

/** A reply can name a run whose port is not open yet, but never one that was replaced. */
export function isCurrentBackendRun(run: string): boolean {
  return connection ? run === lastIncarnation : !replacedIncarnations.has(run)
}

export function onPortOpen(
  listener: (replacement: boolean, restarted: boolean) => void
): () => void {
  portOpenListeners.add(listener)
  return () => {
    portOpenListeners.delete(listener)
  }
}

export function dispatchStream(channel: string, payload: unknown): void {
  streamListeners.get(channel)?.forEach((listener) => listener(payload))
}

export function streamListenerCount(channel: string): number {
  return streamListeners.get(channel)?.size ?? 0
}

export function onStream(channel: string, listener: (payload: unknown) => void): () => void {
  if (ORCA_DESKTOP_CORE_OWNER_IS_BACKEND && !streamListeners.size && !connection) {
    void connect().catch(() => {})
  }
  const listeners = streamListeners.get(channel) ?? new Set()
  streamListeners.set(channel, listeners)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (!listeners.size && streamListeners.get(channel) === listeners) {
      streamListeners.delete(channel)
    }
  }
}

export function onReconnected(listener: () => void): () => void {
  reconnectListeners.add(listener)
  return () => {
    reconnectListeners.delete(listener)
  }
}

export function beginStream(): () => void {
  return connection?.beginStream() ?? (() => {})
}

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
    purpose: BackendConnectionPurpose = 'demand'
  ): Promise<unknown> => (await connect(purpose)).call(method, params)
}
