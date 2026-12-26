/**
 * What overtakes a worktree scan may announce nothing, and a listing without rows leaves a new
 * project looking empty. So once a repo stays unchanged for a moment, its readers hear once more.
 */
import {
  onLocalWorktreeScanGenerationBumped,
  onLocalWorktreeScanGenerationForgotten
} from './local-worktree-scan-generation'

const QUIET_MS = 2_000

export class OvertakenWorktreeRelist {
  /** Null once announced: only a listing that worked arms the repo again, so this can't loop. */
  private readonly timers = new Map<string, ReturnType<typeof setTimeout> | null>()

  constructor(private readonly announce: (repoId: string) => void) {
    onLocalWorktreeScanGenerationBumped((repoId) => {
      if (this.timers.get(repoId)) {
        this.wait(repoId)
      }
    })
    onLocalWorktreeScanGenerationForgotten((repoId) => this.listed(repoId))
  }

  overtaken(repoId: string): void {
    if (this.timers.get(repoId) !== null) {
      this.wait(repoId)
    }
  }

  listed(repoId: string): void {
    clearTimeout(this.timers.get(repoId) ?? undefined)
    this.timers.delete(repoId)
  }

  private wait(repoId: string): void {
    clearTimeout(this.timers.get(repoId) ?? undefined)
    const timer = setTimeout(() => {
      this.timers.set(repoId, null)
      this.announce(repoId)
    }, QUIET_MS)
    timer.unref?.()
    this.timers.set(repoId, timer)
  }
}
