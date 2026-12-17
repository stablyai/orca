import {
  getLoadedHeadlessEmulator,
  loadHeadlessEmulator
} from '../../../daemon/emulation/headless-emulator-loader'

/**
 * Replays terminal-model operations in call order when one arrives before the emulator chunk loads.
 * Spawn/attach preload the chunk, so this only covers a byte that beats that barrier.
 */
export class HeadlessEmulatorGate {
  private queue: (() => void)[] | null = null
  private loading = false

  constructor(
    private readonly load: () => Promise<unknown> = loadHeadlessEmulator,
    private readonly isLoaded: () => boolean = () => getLoadedHeadlessEmulator() !== null
  ) {}

  /** Model creation waits for the chunk; every operation waits behind earlier deferred ones. */
  shouldDefer(createsModel: boolean): boolean {
    return this.queue !== null || (createsModel && !this.isLoaded())
  }

  defer(op: () => void): void {
    ;(this.queue ??= []).push(op)
    this.ensureLoading()
  }

  deferResult<T>(op: () => T | Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.defer(() => {
        try {
          resolve(op())
        } catch (error) {
          reject(error)
        }
      })
    })
  }

  private ensureLoading(): void {
    if (this.loading) {
      return
    }
    this.loading = true
    this.load().then(
      () => {
        this.loading = false
        this.flush()
      },
      () => {
        // Keep the queue; the next deferred operation retries the load.
        this.loading = false
      }
    )
  }

  private flush(): void {
    const ops = this.queue ?? []
    // Cleared first so operations nested in a replayed one run inline, as they did when called.
    this.queue = null
    for (const op of ops) {
      try {
        op()
      } catch (error) {
        console.error('[terminal-model] deferred operation failed', error)
      }
    }
  }
}
