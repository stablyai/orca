/** A project opened again within this window does not read the running distros again. */
export const WSL_MOVE_ORCHESTRATOR_PROJECT_OPENED_THROTTLE_MS = 60_000

type ProjectWake = 'project-opened' | 'project-restored'

/** Per distro: whether a project wake may run now, counting it when it may. */
export class WslMoveProjectOpenedThrottle {
  private readonly last = new Map<string, { at: number; wake: ProjectWake }>()

  take(key: string, wake: ProjectWake, now: number): boolean {
    const last = this.last.get(key)
    // The user's open may connect a host the restore left alone, so a restore never uses it up.
    const covered = last && (last.wake === 'project-opened' || wake === 'project-restored')
    if (covered && now - last.at < WSL_MOVE_ORCHESTRATOR_PROJECT_OPENED_THROTTLE_MS) {
      return false
    }
    this.last.set(key, { at: now, wake })
    return true
  }
}
