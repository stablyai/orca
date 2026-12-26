import { throwIfSignalAborted } from '../../../../shared/concurrency/abort-signal-reason'
import { MAX_TIMER_DELAY_MS } from '../../../../shared/concurrency/timer-delay'
import { remoteRuntimeOneLinkFor } from '../../../../shared/remote-runtime/control/remote-runtime-one-link'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type {
  RemoteRuntimeSubscriptionOptions,
  RemoteRuntimeTransportSubscription,
  RemoteRuntimeTransportSubscriptionCallbacks
} from '../../../../shared/remote-runtime/requests/remote-runtime-subscription-contract'
import { subscribeRemoteRuntimeTransport } from '../../../../shared/remote-runtime/requests/remote-runtime-subscription-transport'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { isWslOrcadEnvironmentId } from '../../../wsl/orcad/wsl-orcad-environment-id'
import { runtimeEnvironmentConnectionPairingKey } from './runtime-environment-capability-evidence'

// One-reply reads only: one whose reused socket dies is sent again on a new socket.
const REUSED_READS = new Set([
  'files.list',
  'files.listAll',
  'files.search',
  'files.searchPaths',
  'git.status',
  'github.prForBranch'
])
const IDLE_SOCKET_MS = 30_000
const MAX_IDLE_SOCKETS_PER_HOST = 3

type ReadSocket = {
  pairingKey: string
  closer: AbortController
  open: boolean
  handle?: RemoteRuntimeTransportSubscription
  idleSince: number
  idleTimer?: ReturnType<typeof setTimeout>
}

const idleSockets = new Map<string, Set<ReadSocket>>()

function takeFromIdle(environmentId: string, socket: ReadSocket): void {
  clearTimeout(socket.idleTimer)
  const idle = idleSockets.get(environmentId)
  if (idle?.delete(socket) && idle.size === 0) {
    idleSockets.delete(environmentId)
  }
}

function closeIdle(environmentId: string, socket: ReadSocket): void {
  takeFromIdle(environmentId, socket)
  socket.closer.abort()
}

function keepIdle(environmentId: string, socket: ReadSocket): void {
  const idle = idleSockets.get(environmentId) ?? new Set()
  if (!socket.open || idle.size >= MAX_IDLE_SOCKETS_PER_HOST) {
    socket.closer.abort()
    return
  }
  socket.idleSince = Date.now()
  socket.idleTimer = setTimeout(closeIdle, IDLE_SOCKET_MS, environmentId, socket)
  socket.idleTimer.unref()
  idleSockets.set(environmentId, idle.add(socket))
}

function reuseIdle(
  environmentId: string,
  pairingKey: string
): (ReadSocket & { handle: RemoteRuntimeTransportSubscription }) | null {
  for (const socket of [...(idleSockets.get(environmentId) ?? [])].toReversed()) {
    const { handle } = socket
    // Wall clock: timers stop while the computer sleeps, and the socket may not have survived that.
    if (
      handle &&
      socket.pairingKey === pairingKey &&
      Date.now() - socket.idleSince < IDLE_SOCKET_MS
    ) {
      takeFromIdle(environmentId, socket)
      return Object.assign(socket, { handle })
    }
    closeIdle(environmentId, socket)
  }
  return null
}

export function closeIdleReadSockets(environmentId: string): void {
  for (const socket of idleSockets.get(environmentId) ?? []) {
    closeIdle(environmentId, socket)
  }
}

/**
 * Opens a stream or cancellable read. Closing its socket is what stops a read on the host, so each
 * has one to itself while it runs; an answered read leaves its signed-in socket to the next.
 */
export async function subscribeRemoteRuntimeReusingSocket<TResult>(
  environmentId: string,
  connection: PairedRuntimeConnection,
  method: string,
  params: unknown,
  timeoutMs: number,
  callbacks: RemoteRuntimeTransportSubscriptionCallbacks<TResult>,
  options: RemoteRuntimeSubscriptionOptions
): Promise<RemoteRuntimeTransportSubscription> {
  // WSL: an open socket could hold the host awake.
  const reuses =
    REUSED_READS.has(method) &&
    !isWslOrcadEnvironmentId(environmentId) &&
    !remoteRuntimeOneLinkFor(connection)
  if (!reuses) {
    return subscribeRemoteRuntimeTransport(
      connection,
      method,
      params,
      timeoutMs,
      callbacks,
      options
    )
  }
  throwIfSignalAborted(options.signal)
  const pairingKey = runtimeEnvironmentConnectionPairingKey(connection)
  let ended = false
  let current: ReadSocket | null = null

  const end = (): boolean => {
    const first = !ended
    ended = true
    options.signal?.removeEventListener('abort', close)
    return first
  }
  // After the answer the socket is no longer this read's to close.
  const close = (): void => {
    if (end()) {
      current?.closer.abort(options.signal?.reason)
    }
  }
  const answer = (socket: ReadSocket, response: RuntimeRpcResponse<TResult>): void => {
    if (end()) {
      keepIdle(environmentId, socket)
      callbacks.onResponse(response)
    }
  }
  const dial = async (): Promise<RemoteRuntimeTransportSubscription> => {
    const socket: ReadSocket = {
      pairingKey,
      closer: new AbortController(),
      open: true,
      idleSince: 0
    }
    current = socket
    const lost = (): void => {
      socket.open = false
      takeFromIdle(environmentId, socket)
    }
    socket.handle = await subscribeRemoteRuntimeTransport<TResult>(
      connection,
      method,
      params,
      timeoutMs,
      {
        onResponse: (response) => answer(socket, response),
        onBinary: (bytes) => !ended && callbacks.onBinary?.(bytes),
        onError: (error) => {
          lost()
          if (!ended) {
            callbacks.onError(error)
          }
        },
        onClose: (...reason) => {
          lost()
          if (end()) {
            callbacks.onClose?.(...reason)
          }
        }
      },
      { ...options, signal: socket.closer.signal }
    )
    return socket.handle
  }

  options.signal?.addEventListener('abort', close, { once: true })
  const reused = reuseIdle(environmentId, pairingKey)
  if (!reused) {
    try {
      return { ...(await dial()), close }
    } catch (error) {
      end()
      throw error
    }
  }
  current = reused
  // Without a deadline of its own: `timeoutMs` bounds opening a read, and its caller bounds the answer.
  void reused.handle.sendRequest!(method, params, MAX_TIMER_DELAY_MS, options.idlePassive)
    .then((response) => answer(reused, response as RuntimeRpcResponse<TResult>))
    .catch(async () => {
      if (!ended) {
        await dial()
      }
    })
    .catch((error) => {
      if (!ended) {
        callbacks.onError(error)
      }
      if (end()) {
        callbacks.onClose?.()
      }
    })
  return { ...reused.handle, close }
}
