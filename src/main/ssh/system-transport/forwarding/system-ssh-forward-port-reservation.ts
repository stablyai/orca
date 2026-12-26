/** Resolve port 0 locally because OpenSSH never reports its -L 0 choice; recover fixed ports only from proven Orca forwards. */
import { connect, createServer } from 'node:net'
import { createSshOperationAbortError } from '../../connection/ssh-exec-options'
import { stopOrphanedOrcaSshForward } from './system-ssh-orphaned-forward'

/** Recovery requires supplied ownership evidence; unrelated listeners retain their bind error. */
export async function reserveLocalForwardPort(
  localPort: number,
  orphanArgs?: readonly string[],
  cancelMuxedForward?: () => Promise<boolean>
): Promise<number> {
  try {
    return await bindLocalForwardPort(localPort)
  } catch (error) {
    const inUse = error instanceof Error && error.cause === 'EADDRINUSE'
    if (!inUse || !(await releaseLocalForwardPort(localPort, orphanArgs, cancelMuxedForward))) {
      throw error
    }
    return bindLocalForwardPort(localPort)
  }
}

async function releaseLocalForwardPort(
  localPort: number,
  orphanArgs?: readonly string[],
  cancelMuxedForward?: () => Promise<boolean>
): Promise<boolean> {
  // Only the exact supplied Orca forward argv permits fixed-port process recovery.
  if (orphanArgs && (await stopOrphanedOrcaSshForward(localPort, orphanArgs))) {
    return true
  }
  // A muxed forward survives its client, so process matching cannot recover it.
  return cancelMuxedForward ? cancelMuxedForward() : false
}

/** Probe then release the port; preserve EADDRINUSE as cause to distinguish contention from unusability. */
function bindLocalForwardPort(localPort: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', (err: NodeJS.ErrnoException) => {
      reject(
        new Error(`Local port 127.0.0.1:${localPort} is not available: ${err.message}`, {
          cause: err.code
        })
      )
    })
    server.once('listening', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : localPort
      server.close(() => resolve(port))
    })
    server.listen(localPort, '127.0.0.1')
  })
}

export function probeLocalForward(
  localPort: number,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port: localPort })
    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort)
      socket.off('connect', onConnect)
      socket.off('error', onError)
      socket.off('timeout', onTimeout)
    }
    const onAbort = (): void => onError(createSshOperationAbortError())
    const onConnect = (): void => {
      cleanup()
      socket.destroy()
      resolve()
    }
    const onError = (err: Error): void => {
      cleanup()
      socket.destroy()
      reject(err)
    }
    const onTimeout = (): void => {
      cleanup()
      socket.destroy()
      reject(new Error(`Timed out probing local forward on 127.0.0.1:${localPort}`))
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', onConnect)
    socket.once('error', onError)
    socket.once('timeout', onTimeout)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) {
      onAbort()
    }
  })
}

export function waitForLocalForwardListener(
  localPort: number,
  timeoutMs: number,
  probeIntervalMs: number
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    let probeTimer: ReturnType<typeof setTimeout> | null = null
    const finish = (ready: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(deadlineTimer)
      if (probeTimer) {
        clearTimeout(probeTimer)
      }
      resolve(ready)
    }
    const deadlineTimer = setTimeout(() => finish(false), timeoutMs)
    const probe = (): void => {
      probeLocalForward(localPort, probeIntervalMs).then(
        () => finish(true),
        () => {
          if (!settled) {
            probeTimer = setTimeout(probe, probeIntervalMs)
          }
        }
      )
    }
    probe()
  })
}
