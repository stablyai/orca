import { abortSignalReason } from '../concurrency/abort-signal-reason'
import { pairingEnvironmentId } from '../remote-runtime/relay/relayed-wsl-host-id'

const [START, MIN, MAX, BUDGET_MS] = [4, 2, 24, 400]

type Waiter = { owner: { inFlight: number }; grant: () => void }
type Server = { limit: number; inFlight: number; baseMs: number; users: number; waiters: Waiter[] }

/** Shared per-server upload allowance that eases off when acknowledgements slow down. */
export function createAttachmentUploadPacer(now: () => number = () => performance.now()) {
  const servers = new Map<string, Server>()
  const drop = (key: string, server: Server): void => {
    if (server.users === 0 && server.inFlight === 0 && server.waiters.length === 0) {
      servers.delete(key)
    }
  }
  const pump = (server: Server): void => {
    for (let i = 0; i < server.waiters.length;) {
      // Keep one piece per file always allowed so a stuck upload cannot stall sibling files.
      if (server.inFlight < server.limit || server.waiters[i]!.owner.inFlight === 0) {
        server.waiters.splice(i, 1)[0]!.grant()
      } else {
        i += 1
      }
    }
  }

  return function openUploadPacer(environmentId: string) {
    const key = pairingEnvironmentId(environmentId)
    let server = servers.get(key)
    if (!server) {
      server = { limit: START, inFlight: 0, baseMs: Infinity, users: 0, waiters: [] }
      servers.set(key, server)
    }
    server.users += 1
    const owner = { inFlight: 0 }
    const active = new Set<(acked: boolean) => void>()
    const closed = new AbortController()

    const acquire = (signal?: AbortSignal): Promise<(acked: boolean) => void> => {
      const abort = signal ? AbortSignal.any([closed.signal, signal]) : closed.signal
      if (abort.aborted) {
        return Promise.reject(abortSignalReason(abort))
      }
      return new Promise((resolve, reject) => {
        const onAbort = (): void => {
          const index = server.waiters.indexOf(waiter)
          if (index !== -1) {
            server.waiters.splice(index, 1)
          }
          drop(key, server)
          reject(abortSignalReason(abort))
        }
        const waiter: Waiter = {
          owner,
          grant: () => {
            abort.removeEventListener('abort', onAbort)
            server.inFlight += 1
            owner.inFlight += 1
            const sentAt = now()
            const release = (acked: boolean): void => {
              if (!active.delete(release)) {
                return
              }
              server.inFlight -= 1
              owner.inFlight -= 1
              if (acked) {
                const elapsed = Math.max(0, now() - sentAt)
                server.baseMs = Math.min(server.baseMs, elapsed)
                server.limit =
                  elapsed <= server.baseMs + BUDGET_MS
                    ? Math.min(MAX, server.limit + 1)
                    : Math.max(MIN, server.limit - 1)
              }
              pump(server)
              drop(key, server)
            }
            active.add(release)
            resolve(release)
          }
        }
        abort.addEventListener('abort', onAbort, { once: true })
        server.waiters.push(waiter)
        pump(server)
      })
    }

    const run = async <T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
      const release = await acquire(signal)
      try {
        const value = await fn()
        release(true)
        return value
      } catch (error) {
        release(false)
        throw error
      }
    }

    const close = (): void => {
      if (closed.signal.aborted) {
        return
      }
      server.users -= 1
      closed.abort(new Error('Upload pacer closed'))
      for (const release of active) {
        release(false)
      }
      drop(key, server)
    }

    return { acquire, run, close }
  }
}

export const openAttachmentUploadPacer = createAttachmentUploadPacer()
