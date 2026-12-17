import { types } from 'node:util'
import { isHostShuttingDown, onHostShutdown } from '../../startup/quit/host-shutdown-state'
import { ptyOwnership } from './provider/ownership-state'
import { capturePtyControlTarget } from './provider/control-target'

export function capturePtyTarget(id: string): () => boolean {
  const current = capturePtyControlTarget(id)
  const owner = ptyOwnership.get(id)
  return () => current() && owner === ptyOwnership.get(id)
}

export function capturePtyInputTarget(id: string): () => boolean {
  const isCurrent = capturePtyTarget(id)
  return () => !isHostShuttingDown() && isCurrent()
}

// Initial dispatch shares IPC's import promise. Only asynchronous input blocks the next write to this PTY.
export class PtyInputQueue {
  private readonly tails = new Map<string, Promise<void>>()

  constructor(private readonly start?: () => Promise<unknown> | undefined) {}

  run<T>(
    id: string,
    write: () => T | Promise<T>,
    refuse: () => T,
    claim?: Promise<boolean>
  ): T | Promise<T> {
    if (isHostShuttingDown()) {
      return refuse()
    }
    const ready = this.start?.()
    if (!ready && !claim && !this.tails.has(id)) {
      return this.track(id, write())
    }
    const isCurrent = capturePtyInputTarget(id)
    const result = Promise.withResolvers<T>()
    let pending = true
    let unsubscribe: (() => void) | undefined
    const finish = (accepted: boolean, track = false): void => {
      if (!pending) {
        return
      }
      pending = false
      // Once handed off, only the provider can settle this write.
      unsubscribe?.()
      try {
        const value = accepted && isCurrent() ? write() : refuse()
        result.resolve(track ? this.track(id, value) : value)
      } catch (error) {
        result.reject(error)
      }
    }
    const cancel = () => finish(false)
    unsubscribe = onHostShutdown(cancel)
    const send = () => {
      if (claim) {
        void claim.then(finish, cancel)
      } else {
        finish(true)
      }
    }
    const dispatch = () => {
      if (!pending) {
        return
      }
      const prior = this.tails.get(id)
      if (!prior && !claim) {
        finish(true, true)
        return
      }
      this.track(id, result.promise)
      if (prior) {
        void prior.then(send)
      } else {
        send()
      }
    }
    if (ready) {
      void ready.then(dispatch, cancel)
    } else {
      dispatch()
    }
    return result.promise
  }

  private track<T>(id: string, result: T | Promise<T>): T | Promise<T> {
    if (types.isPromise(result)) {
      const release = (): void => {
        if (this.tails.get(id) === tail) {
          this.tails.delete(id)
        }
      }
      const tail = result.then(release, release)
      this.tails.set(id, tail)
    }
    return result
  }

  delete(id: string): void {
    this.tails.delete(id)
  }

  clear(): void {
    this.tails.clear()
  }
}
