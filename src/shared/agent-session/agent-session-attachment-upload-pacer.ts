import { abortSignalReason } from '../concurrency/abort-signal-reason'
import { pairingEnvironmentId } from '../remote-runtime/relay/relayed-wsl-host-id'

const BUDGET_MS = 400
type Waiter = { idle: () => boolean; grant: () => void }

class Server {
  users = 0
  limit = 4
  inFlight = 0
  waiters = new Set<Waiter>()
  private baseMs = Infinity
  private lastAt = -Infinity
  private lastMs = Infinity

  acknowledge(sentAt: number): void {
    const at = performance.now()
    const elapsed = at - sentAt
    // Refresh on two late replies only if the remaining pieces can drain within budget.
    const draining = (at - this.lastAt) * Math.max(1, this.inFlight - 1) <= BUDGET_MS
    const recentMin = Math.min(this.lastMs, elapsed)
    if (draining && recentMin > this.baseMs + BUDGET_MS) {
      this.baseMs = recentMin
    }
    this.baseMs = Math.min(this.baseMs, elapsed)
    this.lastAt = at
    this.lastMs = elapsed
    this.limit =
      elapsed > this.baseMs + BUDGET_MS
        ? Math.max(2, this.limit - 1)
        : Math.min(24, this.limit + (draining ? 2 : 1))
  }

  pump(): void {
    for (const waiter of this.waiters) {
      // One piece per file can always progress even when a sibling stalls.
      if (this.inFlight < this.limit || waiter.idle()) {
        this.waiters.delete(waiter)
        waiter.grant()
      }
    }
  }
}

const servers = new Map<string, Server>()

export function openAttachmentUploadPacer(environmentId: string) {
  const key = pairingEnvironmentId(environmentId)
  const server = servers.get(key) ?? new Server()
  servers.set(key, server)
  server.users++
  const closed = new AbortController()
  let held = 0

  const acquire = (signal: AbortSignal): Promise<() => void> => {
    const abort = AbortSignal.any([closed.signal, signal])
    return new Promise((resolve, reject) => {
      abort.throwIfAborted()
      const onAbort = (): void => {
        server.waiters.delete(waiter)
        reject(abortSignalReason(abort))
      }
      const waiter: Waiter = {
        idle: () => held === 0,
        grant: () => {
          abort.removeEventListener('abort', onAbort)
          server.inFlight++
          held++
          const sentAt = performance.now()
          resolve(() => {
            if (closed.signal.aborted) {
              return
            }
            server.acknowledge(sentAt)
            held--
            server.inFlight--
            server.pump()
          })
        }
      }
      abort.addEventListener('abort', onAbort, { once: true })
      server.waiters.add(waiter)
      server.pump()
    })
  }

  const close = (): void => {
    if (closed.signal.aborted) {
      return
    }
    closed.abort(new Error('Upload pacer closed'))
    server.inFlight -= held
    if (--server.users === 0) {
      servers.delete(key)
    } else {
      server.pump()
    }
  }

  return { acquire, close }
}
