import { throwIfSignalAborted } from '../../../../shared/concurrency/abort-signal-reason'

type Waiter = {
  grant: () => void
  cancel: () => void
}

class AbortablePermitGate {
  private active = 0
  private readonly waiters: Waiter[] = []

  constructor(private readonly maxConcurrent: number) {}

  async acquire(signal?: AbortSignal): Promise<() => void> {
    throwIfSignalAborted(signal)
    if (this.active < this.maxConcurrent) {
      this.active += 1
      return this.releaseOnce()
    }
    return new Promise<() => void>((resolve, reject) => {
      const waiter: Waiter = {
        grant: () => {
          signal?.removeEventListener('abort', onAbort)
          if (signal?.aborted) {
            this.releaseSlot()
            reject(signal.reason)
            return
          }
          resolve(this.releaseOnce())
        },
        cancel: () => {
          reject(signal?.reason ?? new Error('The saved conversation import was cancelled.'))
        }
      }
      const onAbort = () => {
        const index = this.waiters.indexOf(waiter)
        if (index !== -1) {
          this.waiters.splice(index, 1)
          waiter.cancel()
        }
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.waiters.push(waiter)
    })
  }

  private releaseOnce(): () => void {
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      this.releaseSlot()
    }
  }

  private releaseSlot(): void {
    const next = this.waiters.shift()
    if (next) {
      next.grant()
      return
    }
    this.active = Math.max(0, this.active - 1)
  }
}

// Host-wide gates bound concurrent SDK selection children and in-flight writer payloads.
const preparationGate = new AbortablePermitGate(1)
const installGate = new AbortablePermitGate(1)

export function admitClaudeImportPreparation(signal?: AbortSignal): Promise<() => void> {
  return preparationGate.acquire(signal)
}

export function admitClaudeImportInstall(signal?: AbortSignal): Promise<() => void> {
  return installGate.acquire(signal)
}
