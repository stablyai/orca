import type { WslMoveOrchestratorPorts } from './wsl-move-orchestrator-ports'

/** A move takes minutes; one that hangs, or waits this long, no longer holds up the other distros. */
export const WSL_MOVE_TURN_LIMIT_MS = 15 * 60_000

/**
 * Orca's own moves run one distro at a time: each sets up a host and reloads the windows. The
 * user's click never waits, but Orca's own wait for it.
 */
export class WslMoveOneAtATime {
  /** The distros whose turn it is, each with the cancel of its limit. */
  private readonly running = new Map<string, () => void>()
  private readonly waiting = new Map<string, (mayGo: boolean) => void>()

  constructor(private readonly schedule: WslMoveOrchestratorPorts['schedule']) {}

  /** Resolves on this distro's turn; false when it gave the turn up. */
  take(key: string): Promise<boolean> {
    // Held from the step's start when the user's ask lapsed during it: never wait for itself.
    this.release(key)
    if (this.running.size === 0) {
      this.takeAtOnce(key)
      return Promise.resolve(true)
    }
    return new Promise((resolve) => this.waiting.set(key, resolve))
  }

  takeAtOnce(key: string): void {
    this.running.get(key)?.()
    this.running.set(
      key,
      this.schedule(WSL_MOVE_TURN_LIMIT_MS, () => this.release(key))
    )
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
    for (const cancelLimit of this.running.values()) {
      cancelLimit()
    }
  }

  release(key: string): void {
    this.running.get(key)?.()
    this.running.delete(key)
    const [next] = this.waiting
    if (next && this.running.size === 0) {
      const [nextKey, resolve] = next
      this.waiting.delete(nextKey)
      this.takeAtOnce(nextKey)
      resolve(true)
    }
  }
}
