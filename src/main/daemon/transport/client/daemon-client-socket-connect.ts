import { addAbortListener, setMaxListeners } from 'node:events'
import { connect, type Socket } from 'node:net'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../../../shared/app-lifecycle/launch/single-instance-exit-code'
import { DaemonProtocolError } from '../../protocol/daemon-errors'
import { ensureDaemonSocketDir } from '../../endpoint/publication/daemon-socket-endpoint-path'
import { startResponsiveDeadline } from './daemon-responsive-deadline'

const owner = new AbortController()
let verifyOwner: (() => Promise<void>) | undefined
export const daemonRuntimeOwner = owner.signal
setMaxListeners(0, daemonRuntimeOwner)

export class DaemonRuntimeOwnershipLostError extends Error {}

export class DaemonRuntimeOwnershipUnverifiableError extends Error {
  constructor(cause?: unknown) {
    super('Could not verify runtime ownership of this profile', { cause })
  }
}

export function rethrowIfDaemonRuntimeOwnershipUncertain(error: unknown): void {
  daemonRuntimeOwner.throwIfAborted()
  if (error instanceof DaemonRuntimeOwnershipUnverifiableError) {
    throw error
  }
}

export function fenceDaemonRuntimeOwner(): void {
  owner.abort(new Error('The runtime no longer owns this profile'))
}

export function fenceDaemonRuntimeOwnerForExit(exit: (exitCode: number) => void): void {
  fenceDaemonRuntimeOwner()
  exit(SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE)
}

export function onDaemonRuntimeOwnerLoss(listener: () => void): () => void {
  const subscription = addAbortListener(daemonRuntimeOwner, listener)
  return () => subscription[Symbol.dispose]()
}

export function installDaemonRuntimeOwnerVerification(verify: () => Promise<void>): void {
  verifyOwner = verify
}

export async function verifyDaemonRuntimeOwner(): Promise<void> {
  daemonRuntimeOwner.throwIfAborted()
  if (verifyOwner) {
    try {
      await verifyOwner()
    } catch (error) {
      if (error instanceof DaemonRuntimeOwnershipLostError) {
        fenceDaemonRuntimeOwner()
      } else {
        daemonRuntimeOwner.throwIfAborted()
        throw error instanceof DaemonRuntimeOwnershipUnverifiableError
          ? error
          : new DaemonRuntimeOwnershipUnverifiableError(error)
      }
    }
    daemonRuntimeOwner.throwIfAborted()
  }
}

export function connectDaemonSocket(socketPath: string, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    daemonRuntimeOwner.throwIfAborted()
    // Reject untrusted socket directories before sending the hello token.
    ensureDaemonSocketDir(socketPath)
    const socket = connect(socketPath)
    // Node's connect signal can retain closed sockets until it aborts.
    const stopOnOwnerLoss = onDaemonRuntimeOwnerLoss(() =>
      socket.destroy(daemonRuntimeOwner.reason)
    )
    socket.once('close', stopOnOwnerLoss)
    const cleanup = (): void => {
      cancelDeadline()
      socket.removeListener('connect', onConnect)
      socket.removeListener('error', onError)
    }
    const onConnect = (): void => {
      cleanup()
      resolve(socket)
    }
    const onError = (err: Error): void => {
      cleanup()
      reject(err)
    }
    // A connect that completed while this process was frozen must not be timed out ahead of its event.
    const cancelDeadline = startResponsiveDeadline(timeoutMs, () => {
      cleanup()
      socket.destroy()
      reject(new DaemonProtocolError('Connection timed out'))
    })

    socket.on('connect', onConnect)
    socket.on('error', onError)
  })
}

// Watch the authenticated control socket for failure until its permanent close handlers are armed.
export function watchControlSocketBootstrap(
  socket: Socket,
  connectSocket: typeof connectDaemonSocket
): {
  race: <T>(step: Promise<T>) => Promise<T>
  connect: (socketPath: string, timeoutMs: number) => Promise<Socket>
  stop: () => void
} {
  const failure = Promise.withResolvers<never>()
  const onClose = (): void =>
    failure.reject(new DaemonProtocolError('Control socket closed during connection'))
  socket.on('error', failure.reject)
  socket.on('close', onClose)
  const race = <T>(step: Promise<T>): Promise<T> => Promise.race([step, failure.promise])
  return {
    race,
    connect: (socketPath, timeoutMs) => {
      const connecting = connectSocket(socketPath, timeoutMs)
      return race(connecting).catch((error: unknown) => {
        // A socket that connects after the attempt failed has no owner left to close it.
        void connecting.then(
          (late) => late.destroy(),
          () => {}
        )
        throw error
      })
    },
    stop: () => {
      socket.off('error', failure.reject)
      socket.off('close', onClose)
    }
  }
}

// Capture socket values because teardown nulls the client fields before cleanup.
export function armDaemonSocketCloseHandlers(
  controlSocket: Socket,
  streamSocket: Socket,
  handleClose: () => void,
  drainStream: (done: () => void) => void
): () => void {
  // Drain buffered output before control close destroys the stream socket.
  const handleControlClose = (): void => drainStream(handleClose)
  controlSocket.on('close', handleControlClose)
  controlSocket.on('error', handleControlClose)
  streamSocket.on('close', handleClose)
  streamSocket.on('error', handleClose)
  return () => {
    controlSocket.off('close', handleControlClose)
    controlSocket.off('error', handleControlClose)
    streamSocket.off('close', handleClose)
    streamSocket.off('error', handleClose)
  }
}

export function waitForDaemonConnectionAttempt(
  attempt: Promise<void>,
  timeoutMs: number
): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancelDeadline = startResponsiveDeadline(timeoutMs, () => {
      reject(new DaemonProtocolError('Connection attempt wait timed out'))
    })
    attempt.then(
      () => {
        cancelDeadline()
        resolve()
      },
      (error) => {
        cancelDeadline()
        reject(error)
      }
    )
  })
}
