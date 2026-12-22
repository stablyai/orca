/** Only one host terminal or chat can own focus; serialize navigation and collapse pending jobs to newest to avoid freezing large remote fleets.
 * In-flight jobs recheck generation before claiming navigation; activation and reconnect bounds remain separate. */

export type TerminalFocusNavigationContext = {
  /** True while this job is still the newest focus request. */
  isCurrent: () => boolean
}

export type TerminalFocusNavigationJob<TResult> = {
  /** Stable key for diagnostics (usually terminal handle). */
  key: string
  /** Recheck ctx.isCurrent around expensive host work; obsolete jobs must not claim navigation. */
  run: (ctx: TerminalFocusNavigationContext) => Promise<TResult>
  /** Superseded results must not navigate and should report navigated: false. */
  resolveSuperseded: (completed?: TResult) => TResult
}

type PendingJob = {
  key: string
  generation: number
  execute: (ctx: TerminalFocusNavigationContext) => Promise<void>
  supersede: () => void
}

export class TerminalFocusNavigationCoalescer {
  private running = false
  private pending: PendingJob | null = null
  private activeKey: string | null = null
  private generation = 0

  getState(): {
    running: boolean
    activeKey: string | null
    pendingKey: string | null
    generation: number
  } {
    return {
      running: this.running,
      activeKey: this.activeKey,
      pendingKey: this.pending?.key ?? null,
      generation: this.generation
    }
  }

  run<TResult>(job: TerminalFocusNavigationJob<TResult>): Promise<TResult> {
    return new Promise<TResult>((resolve, reject) => {
      const supersede = (): void => {
        try {
          resolve(job.resolveSuperseded())
        } catch (error) {
          reject(error)
        }
      }
      this.pending?.supersede()
      this.pending = {
        key: job.key,
        generation: ++this.generation,
        execute: async (ctx) => {
          try {
            const result = await job.run(ctx)
            resolve(ctx.isCurrent() ? result : job.resolveSuperseded(result))
          } catch (error) {
            if (ctx.isCurrent()) {
              reject(error)
            } else {
              supersede()
            }
          }
        },
        supersede
      }
      void this.pump()
    })
  }

  private async pump(): Promise<void> {
    if (this.running) {
      return
    }
    this.running = true
    try {
      while (this.pending) {
        const job = this.pending
        this.pending = null
        this.activeKey = job.key
        const ctx: TerminalFocusNavigationContext = {
          isCurrent: () => job.generation === this.generation
        }
        try {
          if (!ctx.isCurrent()) {
            job.supersede()
            continue
          }
          await job.execute(ctx)
        } finally {
          this.activeKey = null
        }
      }
    } finally {
      this.running = false
      if (this.pending) {
        void this.pump()
      }
    }
  }
}
