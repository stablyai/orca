/** `open`: a page the user is looking at. `prefetch`: a hover guessing at the next page. */
export type PluginPreviewReadPriority = 'open' | 'prefetch'

type Job<T> = {
  priority: PluginPreviewReadPriority
  keep: boolean
  load: () => Promise<T>
  outcome: PromiseWithResolvers<T>
}

/**
 * Plugin preview reads, each a Git download: identical reads share one run, at most `maxRunning`
 * run at once with opened pages ahead of hover prefetches, and successes asked with `keep` are
 * reused until `keepMs` passes. A failure is never kept, so the next read downloads again.
 */
export class PluginPreviewReadQueue<T> {
  private readonly kept = new Map<string, { value: T; expiresAt: number }>()
  private readonly pending = new Map<string, Job<T>>()
  private readonly waiting: string[] = []
  private running = 0

  constructor(
    private readonly options: {
      maxRunning: number
      maxKept: number
      keepMs: number
      now?: () => number
    }
  ) {}

  read(
    key: string,
    request: { priority: PluginPreviewReadPriority; keep: boolean },
    load: () => Promise<T>
  ): Promise<T> {
    const kept = this.kept.get(key)
    this.kept.delete(key)
    if (kept && kept.expiresAt > this.now()) {
      this.kept.set(key, kept)
      return Promise.resolve(kept.value)
    }
    const joined = this.pending.get(key)
    if (joined) {
      // Why: a page opened on a plugin a hover already queued must not wait behind other hovers.
      if (request.priority === 'open') {
        joined.priority = 'open'
      }
      return joined.outcome.promise
    }
    const job: Job<T> = { ...request, load, outcome: Promise.withResolvers<T>() }
    this.pending.set(key, job)
    this.waiting.push(key)
    this.pump()
    return job.outcome.promise
  }

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  private pump(): void {
    while (this.running < this.options.maxRunning && this.waiting.length > 0) {
      const opened = this.waiting.findIndex((key) => this.pending.get(key)?.priority === 'open')
      const [key] = this.waiting.splice(Math.max(opened, 0), 1)
      const job = key === undefined ? undefined : this.pending.get(key)
      if (key !== undefined && job) {
        this.start(key, job)
      }
    }
  }

  private start(key: string, job: Job<T>): void {
    this.running += 1
    // Why before settling: a read right after a failure must start a new download, not join it.
    const finish = (): void => {
      this.running -= 1
      this.pending.delete(key)
      this.pump()
    }
    // Why new Promise: a load that throws synchronously must still free its slot.
    void new Promise<T>((resolve) => resolve(job.load())).then(
      (value) => {
        if (job.keep) {
          this.keep(key, value)
        }
        finish()
        job.outcome.resolve(value)
      },
      (error: unknown) => {
        finish()
        job.outcome.reject(error)
      }
    )
  }

  private keep(key: string, value: T): void {
    this.kept.set(key, { value, expiresAt: this.now() + this.options.keepMs })
    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= this.options.maxKept) {
        break
      }
      this.kept.delete(oldest)
    }
  }
}
