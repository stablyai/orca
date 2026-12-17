import { types } from 'node:util'
import { isHostShuttingDown } from '../../startup/quit/host-shutdown-state'
import { ptyIncarnationById, ptyOwnership } from './provider/ownership-state'
import { tryGetProviderForPty } from './provider/registry'

export function capturePtyTarget(id: string): () => boolean {
  const incarnation = ptyIncarnationById.get(id)
  const owner = ptyOwnership.get(id)
  const provider = tryGetProviderForPty(id)
  return () =>
    incarnation === ptyIncarnationById.get(id) &&
    owner === ptyOwnership.get(id) &&
    provider === tryGetProviderForPty(id)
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
    const deliver = (): T | Promise<T> => (isCurrent() ? write() : refuse())
    const dispatch = (): T | Promise<T> => {
      const prior = this.tails.get(id)
      const send = () => (claim ? claim.then((ok) => (ok ? deliver() : refuse())) : deliver())
      return this.track(id, prior ? prior.then(send) : send())
    }
    return ready ? ready.then(dispatch, refuse) : dispatch()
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
