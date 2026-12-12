import { withCodexUsageRetry } from '../providers/codex/codex-usage-refresh-retry'

type ActivePass = {
  promise: Promise<void>
  forced: boolean
  generation: number
  signal: AbortSignal | null
}

type RunOptions = {
  force: boolean
  isStopped: () => boolean
  getGeneration: () => number
  runPass: (force: boolean, setSignal: (signal: AbortSignal) => void) => Promise<void>
}

/** Coordinates inactive Codex usage passes: drops non-forced overlaps and coalesces forced manual refreshes. */
export class InactiveCodexFetchQueue {
  private activePass: ActivePass | null = null
  private queuedForce: PromiseWithResolvers<void> | null = null

  clearQueued(): void {
    this.queuedForce?.resolve()
    this.queuedForce = null
  }

  async run(options: RunOptions): Promise<void> {
    if (options.isStopped()) {
      return
    }
    const active = this.activePass
    if (active) {
      if (!options.force) {
        return
      }
      if (this.queuedForce) {
        await this.queuedForce.promise
        return
      }
      // Coalesce onto an already-forced live pass of the same generation to avoid duplicate probes.
      if (
        active.forced &&
        !active.signal?.aborted &&
        active.generation === options.getGeneration()
      ) {
        await active.promise
        return
      }
      const queued = Promise.withResolvers<void>()
      this.queuedForce = queued
      await queued.promise
      return
    }
    const initial = Promise.withResolvers<void>()
    const pass: ActivePass = {
      promise: initial.promise,
      forced: options.force,
      generation: options.getGeneration(),
      signal: null
    }
    this.activePass = pass
    void this.drain(options, pass, initial)
    await initial.promise
  }

  private async drain(
    options: RunOptions,
    pass: ActivePass,
    deferred: PromiseWithResolvers<void>
  ): Promise<void> {
    let current = pass
    let currentDeferred = deferred
    try {
      for (;;) {
        current.signal = null
        try {
          const execute = () =>
            options.runPass(current.forced, (signal) => {
              current.signal = signal
            })
          await (current.forced ? withCodexUsageRetry(execute) : execute())
        } catch (error) {
          console.warn('[rate-limits] Inactive Codex accounts refresh failed:', error)
        } finally {
          currentDeferred.resolve()
        }
        if (options.isStopped()) {
          return
        }
        const queued = this.queuedForce
        this.queuedForce = null
        if (!queued) {
          return
        }
        currentDeferred = queued
        current = {
          promise: queued.promise,
          forced: true,
          generation: options.getGeneration(),
          signal: null
        }
        this.activePass = current
      }
    } finally {
      this.activePass = null
      this.clearQueued()
    }
  }
}
