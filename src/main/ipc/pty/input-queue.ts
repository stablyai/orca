import { types } from 'node:util'
import type { Store } from '../../persistence/loading-store/store'
import { isHostShuttingDown, onHostShutdown } from '../../startup/quit/host-shutdown-state'
import { capturePtyControlTarget } from './provider/control-target'
import { ptyIncarnationById } from './provider/ownership-state'
import { tryGetProviderForPty } from './provider/registry'
import { hasAttachedPtyIdentity, savedPtyBinding } from './provider/restored-shutdown'

function inputRoute(id: string, store?: Store) {
  if (isHostShuttingDown()) {
    return null
  }
  if (hasAttachedPtyIdentity(id)) {
    return undefined
  }
  const saved = savedPtyBinding(id, store)
  const route = tryGetProviderForPty(id)?.getPtyRoute?.(id)
  const cached = ptyIncarnationById.get(id)
  if (
    saved === null ||
    (saved?.incarnationId && saved.incarnationId !== route?.incarnationId) ||
    (cached && cached !== route?.incarnationId)
  ) {
    return null
  }
  return route
}

type InputGeneration = {
  tail?: Promise<void>
  claim?: Promise<boolean>
  pending?: Set<() => void>
}

// An inventory-only PTY can exit and return with the same host and no attached incarnation.
export class PtyInputQueue {
  private readonly generations = new Map<string, InputGeneration>()

  constructor(
    private readonly start?: () => Promise<unknown> | undefined,
    private readonly store?: Store
  ) {}

  private generation(id: string): InputGeneration {
    let generation = this.generations.get(id)
    if (!generation) {
      generation = {}
      this.generations.set(id, generation)
    }
    return generation
  }

  private release(id: string, generation: InputGeneration): void {
    if (
      !generation.tail &&
      !generation.claim &&
      !generation.pending?.size &&
      this.generations.get(id) === generation
    ) {
      this.generations.delete(id)
    }
  }

  captureTarget(id: string, route = inputRoute(id, this.store)): () => boolean {
    const generation = this.generations.get(id)
    const current = capturePtyControlTarget(id, undefined, this.store)
    return () => {
      if (isHostShuttingDown() || this.generations.get(id) !== generation || !current()) {
        return false
      }
      if (!route) {
        return route !== null
      }
      const live = tryGetProviderForPty(id)?.getPtyRoute?.(id)
      return live?.provider === route.provider && live.incarnationId === route.incarnationId
    }
  }

  // Controls can interrupt a blocked write, but must retire with the same PTY.
  watchControl(id: string, startup?: Promise<void>) {
    const generation = this.generation(id)
    const pending = (generation.pending ??= new Set())
    const current = capturePtyControlTarget(id, startup, this.store)
    const release = () => {
      pending.delete(release)
      this.release(id, generation)
    }
    pending.add(release)
    return { current: () => pending.has(release) && current(), release }
  }

  viewportClaim(id: string): Promise<boolean> | undefined {
    return this.generations.get(id)?.claim
  }

  claimViewport(id: string, claim: () => Promise<boolean>): void {
    const route = inputRoute(id, this.store)
    if (route === null) {
      return
    }
    const generation = this.generation(id)
    const prior = generation.claim
    const current = this.captureTarget(id, route)
    // Mirrored panes join any in-flight resize, but a replacement shell never inherits it.
    const result = (prior ? prior.then(() => current() && claim()) : claim()).catch((error) => {
      console.error('[pty] remote desktop host claim failed; gated input will be discarded', error)
      return false
    })
    generation.claim = result
    void result.then(() => {
      if (generation.claim === result) {
        generation.claim = undefined
        this.release(id, generation)
      }
    })
  }

  run<T>(
    id: string,
    write: () => T | Promise<T>,
    refuse: () => T,
    claim?: Promise<boolean>,
    afterWait?: () => Promise<boolean>
  ): T | Promise<T> {
    const route = inputRoute(id, this.store)
    if (route === null) {
      return refuse()
    }
    const ready = this.start?.()
    const generation = this.generation(id)
    if (!ready && !claim && !generation.tail) {
      try {
        return this.track(generation, id, write())
      } finally {
        this.release(id, generation)
      }
    }
    const isCurrent = this.captureTarget(id, route)
    const result = Promise.withResolvers<T>()
    const pending = (generation.pending ??= new Set())
    let unsubscribe: (() => void) | undefined
    const finish = (accepted: boolean, track = false): void => {
      if (!pending.delete(cancel)) {
        return
      }
      // Once handed off, only the provider can settle this write.
      unsubscribe?.()
      try {
        const value = accepted && isCurrent() ? write() : refuse()
        result.resolve(track ? this.track(generation, id, value) : value)
      } catch (error) {
        result.reject(error)
      } finally {
        this.release(id, generation)
      }
    }
    const cancel = () => finish(false)
    pending.add(cancel)
    unsubscribe = onHostShutdown(cancel)
    const send = async () => {
      try {
        if (claim && !(await claim)) {
          return cancel()
        }
        // A delayed proof owns this queue slot. Recheck identity again after the read.
        finish(!afterWait || (pending.has(cancel) && isCurrent() && (await afterWait())))
      } catch {
        cancel()
      }
    }
    const dispatch = () => {
      if (!pending.has(cancel)) {
        return
      }
      const prior = generation.tail
      if (!prior && !claim && !afterWait) {
        finish(true, true)
        return
      }
      this.track(generation, id, result.promise)
      if (prior) {
        void prior.then(send)
      } else {
        void send()
      }
    }
    if (ready) {
      void ready.then(dispatch, cancel)
    } else {
      dispatch()
    }
    return result.promise
  }

  private track<T>(
    generation: InputGeneration,
    id: string,
    result: T | Promise<T>
  ): T | Promise<T> {
    if (types.isPromise(result)) {
      const release = (): void => {
        if (generation.tail === tail) {
          generation.tail = undefined
          this.release(id, generation)
        }
      }
      const tail = result.then(release, release)
      generation.tail = tail
    }
    return result
  }

  delete(id: string): void {
    const generation = this.generations.get(id)
    this.generations.delete(id)
    generation?.pending?.forEach((cancel) => cancel())
  }

  clear(): void {
    for (const id of this.generations.keys()) {
      this.delete(id)
    }
  }
}
