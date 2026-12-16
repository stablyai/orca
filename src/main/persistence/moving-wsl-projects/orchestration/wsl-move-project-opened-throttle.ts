/** A project opened again within this window does not read the running distros again. */
export const WSL_MOVE_ORCHESTRATOR_PROJECT_OPENED_THROTTLE_MS = 60_000

/** Per distro: whether a project-opened wake may run now, counting it when it may. */
export class WslMoveProjectOpenedThrottle {
  private readonly openedAt = new Map<string, number>()

  take(key: string, now: number): boolean {
    const last = this.openedAt.get(key)
    if (last !== undefined && now - last < WSL_MOVE_ORCHESTRATOR_PROJECT_OPENED_THROTTLE_MS) {
      return false
    }
    this.openedAt.set(key, now)
    return true
  }
}
