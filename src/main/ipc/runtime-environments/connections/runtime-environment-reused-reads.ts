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
// A network change can kill a socket without closing it, so a quiet one is asked for a sign of life.
const QUIET_READ_MS = 1_500
const SIGN_OF_LIFE_MS = 2_500

type ReadSocket = {
  pairingKey: string
  closer: AbortController
  open: boolean
  era: number
  handle?: RemoteRuntimeTransportSubscription
  idleSince: number
  idleTimer?: ReturnType<typeof setTimeout>
}

const idleSockets = new Map<string, Set<ReadSocket>>()
// Moves on with every close, so a socket still reading at that moment isn't kept afterwards.
let era = 0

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
  if (!socket.open || socket.era !== era || idle.size >= MAX_IDLE_SOCKETS_PER_HOST) {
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

export function closeAllIdleReadSockets(): void {
  for (const environmentId of idleSockets.keys()) {
    closeIdleReadSockets(environmentId)
  }
  era++
}

export function closeIdleReadSockets(environmentId: string): void {
  era++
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
  const sockets = new Set<ReadSocket>()
  let ended = false
  let quietTimer: ReturnType<typeof setTimeout> | undefined
  let redialed: Promise<unknown> | undefined

  const end = (): boolean => {
    const first = !ended
    ended = true
    clearTimeout(quietTimer)
    options.signal?.removeEventListener('abort', close)
    return first
  }
  // After the answer the socket is no longer this read's to close.
  const close = (): void => {
    if (end()) {
      sockets.forEach((socket) => socket.closer.abort(options.signal?.reason))
    }
  }
  const answer = (socket: ReadSocket, response: RuntimeRpcResponse<TResult>): void => {
    if (end()) {
      sockets.delete(socket)
      sockets.forEach((other) => other.closer.abort())
      keepIdle(environmentId, socket)
      callbacks.onResponse(response)
    }
  }
  const dial = async (): Promise<RemoteRuntimeTransportSubscription> => {
    const socket: ReadSocket = {
      pairingKey,
      closer: new AbortController(),
      open: true,
      era,
      idleSince: 0
    }
    sockets.add(socket)
    const lost = (): void => {
      socket.open = false
      sockets.delete(socket)
      takeFromIdle(environmentId, socket)
    }
    try {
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
            if (!ended && sockets.size === 0) {
              callbacks.onError(error)
            }
          },
          onClose: (...reason) => {
            lost()
            if (sockets.size === 0 && end()) {
              callbacks.onClose?.(...reason)
            }
          }
        },
        { ...options, signal: socket.closer.signal }
      )
    } catch (error) {
      lost()
      throw error
    }
    return socket.handle
  }

  // A one-reply read sends nothing more, and its socket may be another read's by then.
  const lease = ({ requestId }: RemoteRuntimeTransportSubscription) => ({
    requestId,
    close,
    sendBinary: () => false
  })

  options.signal?.addEventListener('abort', close, { once: true })
  const reused = reuseIdle(environmentId, pairingKey)
  if (!reused) {
    try {
      return lease(await dial())
    } catch (error) {
      end()
      throw error
    }
  }
  const { handle } = reused
  sockets.add(reused)
  const redial = (): Promise<unknown> => (redialed ??= ended ? Promise.resolve() : dial())
  const failUnlessReading = (error: Error & { code: string }): void => {
    if (!ended && sockets.size === 0) {
      callbacks.onError(error)
      if (end()) {
        callbacks.onClose?.()
      }
    }
  }
  // Without a deadline of its own: `timeoutMs` bounds opening a read, and its caller bounds the answer.
  void handle.sendRequest!(method, params, MAX_TIMER_DELAY_MS, options.idlePassive).then(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reply to `method`, whose result type the caller names.
    (response) => answer(reused, response as RuntimeRpcResponse<TResult>),
    (error) => {
      clearTimeout(quietTimer)
      sockets.delete(reused)
      reused.closer.abort()
      return redial().then(() => failUnlessReading(error), failUnlessReading)
    }
  )
  const askForSignOfLife = (): void => {
    const received = handle.bytesReceived?.()
    let replied = false
    // Its own timeout would close the socket.
    handle.sendRequest!('status.get', undefined, MAX_TIMER_DELAY_MS, true).then(
      () => (replied = true),
      () => {}
    )
    quietTimer = setTimeout(() => {
      if (replied || handle.bytesReceived?.() !== received) {
        askForSignOfLife()
        return
      }
      closeIdleReadSockets(environmentId)
      // The quiet socket stays in the race while the new one opens.
      redial().catch((error) => {
        sockets.forEach((socket) => socket.closer.abort())
        sockets.clear()
        failUnlessReading(error)
      })
    }, SIGN_OF_LIFE_MS)
  }
  quietTimer = setTimeout(askForSignOfLife, QUIET_READ_MS)
  return lease(handle)
}
