/**
 * Orca's own moves run one distro at a time: each sets up a host and reloads the windows. The
 * user's step never waits, but Orca's own wait for it.
 */
export class WslMoveOneAtATime {
  private readonly running = new Set<string>()
  private readonly waiting = new Map<string, (mayGo: boolean) => void>()

  /** Resolves on this distro's turn; false when it gave the turn up. */
  take(key: string): Promise<boolean> {
    if (this.running.size === 0) {
      this.running.add(key)
      return Promise.resolve(true)
    }
    return new Promise((resolve) => this.waiting.set(key, resolve))
  }

  takeAtOnce(key: string): void {
    this.running.add(key)
  }

  /** Ends the wait of a distro whose user now acts themselves. */
  giveUp(key: string): void {
    const resolve = this.waiting.get(key)
    this.waiting.delete(key)
    resolve?.(false)
  }

  giveUpAll(): void {
    for (const key of this.waiting.keys()) {
      this.giveUp(key)
    }
  }

  release(key: string): void {
    this.running.delete(key)
    const [next] = this.waiting
    if (next && this.running.size === 0) {
      const [nextKey, resolve] = next
      this.waiting.delete(nextKey)
      this.running.add(nextKey)
      resolve(true)
    }
  }
}
