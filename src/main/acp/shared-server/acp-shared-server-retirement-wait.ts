import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpSharedServer } from './acp-shared-server'

export function waitForRetiredAcpServerChange(
  retired: Set<AcpSharedServer>,
  failedStops: Set<AcpSharedServer>,
  retiredWaiters: Map<AcpSharedServer, Set<() => void>>,
  server: AcpSharedServer,
  isPoolClosed: () => boolean,
  signal?: AbortSignal
): Promise<void> {
  if (
    !retired.has(server) ||
    server.exited ||
    !server.hasActiveLeases ||
    failedStops.has(server) ||
    isPoolClosed()
  ) {
    return Promise.resolve()
  }
  if (signal?.aborted) {
    return Promise.reject(new AcpConnectionClosedError('ACP shared server open aborted'))
  }
  return new Promise<void>((resolve, reject) => {
    let waiters = retiredWaiters.get(server)
    if (!waiters) {
      waiters = new Set()
      retiredWaiters.set(server, waiters)
    }
    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort)
      waiters.delete(onWake)
      if (waiters.size === 0) {
        retiredWaiters.delete(server)
      }
    }
    const onWake = (): void => {
      cleanup()
      resolve()
    }
    const onAbort = (): void => {
      cleanup()
      reject(new AcpConnectionClosedError('ACP shared server open aborted'))
    }
    waiters.add(onWake)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
