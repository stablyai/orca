import type { OrchestrationDb } from '../orchestration-db'
import type { OrchestrationDbCompaction, OrchestrationDbSwap } from './orchestration-db-compaction'

export class LazyOrchestrationDbCompaction {
  private instance: OrchestrationDbCompaction | null = null
  private pending: Promise<OrchestrationDbCompaction> | null = null
  private stopped = false

  constructor(
    private readonly orchestrationDb: OrchestrationDb,
    private readonly filename: string,
    private readonly isEnabled: () => boolean
  ) {}

  private load(): Promise<OrchestrationDbCompaction> {
    if (this.instance) {
      return Promise.resolve(this.instance)
    }
    if (!this.pending) {
      const pending = import('./orchestration-db-compaction')
        .then(({ OrchestrationDbCompaction }) => {
          const instance = new OrchestrationDbCompaction(
            this.orchestrationDb,
            this.filename,
            this.isEnabled
          )
          if (this.stopped) {
            instance.stop()
          }
          this.instance = instance
          return instance
        })
        .catch((error: unknown) => {
          if (this.pending === pending) {
            this.pending = null
          }
          throw error
        })
      this.pending = pending
    }
    return this.pending
  }

  get hasCopy(): boolean {
    return this.instance?.hasCopy ?? false
  }

  get defersPrune(): boolean {
    return this.instance?.defersPrune ?? false
  }

  async tick(): Promise<void> {
    if (this.stopped) {
      return
    }
    const instance = await this.load()
    if (this.stopped) {
      return
    }
    await instance.tick()
  }

  stop(): void {
    this.stopped = true
    this.instance?.stop()
  }

  async discardUnfinishedCopy(): Promise<void> {
    if (this.instance) {
      await this.instance.discardUnfinishedCopy()
    }
  }

  async swapAtQuit(detach: () => Promise<void>): Promise<OrchestrationDbSwap> {
    return this.instance ? this.instance.swapAtQuit(detach) : { kind: 'none' }
  }
}
