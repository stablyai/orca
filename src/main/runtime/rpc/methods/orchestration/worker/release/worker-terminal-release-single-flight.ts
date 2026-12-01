import type { WorkerTerminalReleaseRuntime } from '../../../../../orchestration/terminal-authority/release/worker-terminal-release-runtime'

export type WorkerTerminalReleaseFlight = {
  readonly recoveryRequested: boolean
  /** The newest generation this flight answers for; raised only by a join after its close was invoked. */
  readonly servedGeneration: number
  /** Started behind an earlier flight, so its admission may be stale by the time it runs. */
  readonly queued: boolean
  /** Its close is invoked: a newer request now shares that close rather than queueing behind it. */
  markAccepted(): void
}

type ActiveRelease<T> = {
  generation: number
  servedGeneration: number
  accepted: boolean
  recoveryRequested: boolean
  queued: boolean
  markAccepted(): void
  promise: Promise<T>
}

/** One release per resource and generation per runtime: a timer, recovery and an explicit release all join it. */
export class WorkerTerminalReleaseSingleFlight<T> {
  private readonly activeByRuntime = new WeakMap<
    WorkerTerminalReleaseRuntime,
    Map<string, ActiveRelease<T>>
  >()

  run(
    runtime: WorkerTerminalReleaseRuntime,
    key: string,
    mode: 'interactive' | 'recovery' | undefined,
    start: (active: { readonly recoveryRequested: boolean }) => Promise<T>
  ): Promise<T> {
    return this.enqueue(runtime, key, 0, mode, start).promise
  }

  /**
   * Joins the latest flight of the same generation, or one whose close is already invoked. A newer
   * generation (a keep-open, then a new request) queues behind it and runs on its own evidence.
   */
  enqueue(
    runtime: WorkerTerminalReleaseRuntime,
    key: string,
    generation: number,
    mode: 'interactive' | 'recovery' | undefined,
    start: (flight: WorkerTerminalReleaseFlight) => Promise<T>
  ): { role: 'leader' | 'joiner'; promise: Promise<T> } {
    let activeByKey = this.activeByRuntime.get(runtime)
    if (!activeByKey) {
      activeByKey = new Map()
      this.activeByRuntime.set(runtime, activeByKey)
    }
    const latest = activeByKey.get(key)
    if (latest && (latest.generation === generation || latest.accepted)) {
      latest.recoveryRequested ||= mode === 'recovery'
      latest.servedGeneration = Math.max(latest.servedGeneration, generation)
      return { role: 'joiner', promise: latest.promise }
    }
    const record: Omit<ActiveRelease<T>, 'promise'> = {
      generation,
      servedGeneration: generation,
      accepted: false,
      recoveryRequested: mode === 'recovery',
      queued: latest !== undefined,
      markAccepted: () => {
        record.accepted = true
      }
    }
    const begin = (): Promise<T> => start(record)
    // A failed predecessor never wedges the queue; with none, the release starts synchronously.
    const promise = (latest ? latest.promise.then(begin, begin) : begin()).finally(() => {
      if (activeByKey.get(key) === entry) {
        activeByKey.delete(key)
      }
    })
    const entry: ActiveRelease<T> = Object.assign(record, { promise })
    activeByKey.set(key, entry)
    return { role: 'leader', promise }
  }
}
