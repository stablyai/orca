import { piRpcIdle, piRpcStateSchema, type PiRpcState } from './rpc-protocol'

type IdleCheckDeps = {
  request: () => Promise<unknown>
  prepareObservation?: (() => (state: PiRpcState) => void) | undefined
  current: (revision: number) => boolean
  /** Optional post-idle leaf lookup guarded by the same revision check; failures degrade to undefined. */
  resolveTurnLeaf?: ((sessionFile: string) => Promise<string | null>) | undefined
  diagnostic?: ((error: unknown) => void) | undefined
  settled: (state: PiRpcState, providerTurnId?: string) => void
  failed: (error: Error) => void
}

/** Detached compaction and new input invalidate an older settled signal and its idle reply. */
export class PiRpcIdleCheck {
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  private resolvingRevision?: number
  private ended = false
  constructor(private readonly deps: IdleCheckDeps) {}

  schedule(revision: number, attempt = 0): void {
    queueMicrotask(() => {
      if (this.ended || !this.deps.current(revision)) {
        return
      }
      const observe = this.deps.prepareObservation?.()
      void this.deps
        .request()
        .then((value) => {
          if (this.ended || !this.deps.current(revision)) {
            return
          }
          const state = piRpcStateSchema.parse(value)
          observe?.(state)
          if (piRpcIdle(state)) {
            this.complete(state, revision)
          }
        })
        .catch((error: unknown) => {
          if (this.ended || !this.deps.current(revision)) {
            return
          }
          if (attempt >= 2) {
            this.deps.failed(error instanceof Error ? error : new Error(String(error)))
            return
          }
          const timer = setTimeout(() => {
            this.timers.delete(timer)
            this.schedule(revision, attempt + 1)
          }, 100)
          timer.unref()
          this.timers.add(timer)
        })
    })
  }

  private complete(state: PiRpcState, revision: number): void {
    const resolveLeaf = this.deps.resolveTurnLeaf
    if (!resolveLeaf) {
      this.deps.settled(state)
      return
    }
    if (this.resolvingRevision === revision) {
      return
    }
    this.resolvingRevision = revision
    void resolveLeaf(state.sessionFile)
      .catch((error: unknown) => {
        this.deps.diagnostic?.(error)
        return null
      })
      .then((leafId) => {
        if (this.resolvingRevision === revision) {
          this.resolvingRevision = undefined
        }
        if (this.ended || !this.deps.current(revision)) {
          return
        }
        this.deps.settled(state, leafId ?? undefined)
      })
  }

  dispose(): void {
    this.ended = true
    this.resolvingRevision = undefined
    for (const timer of this.timers) {
      clearTimeout(timer)
    }
    this.timers.clear()
  }
}
