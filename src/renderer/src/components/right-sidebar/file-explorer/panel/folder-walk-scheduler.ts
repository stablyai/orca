/** Rest between walk cycles while files keep changing. */
export const FOLDER_WALK_COOLDOWN_MS = 5000

type FolderWalkScheduler = {
  request: () => void
  stop: () => void
}

/**
 * Runs one walk at a time. Changes during a walk get one follow-up walk. Changes during that
 * follow-up wait for a cooldown, so no change is lost and a busy build cannot chain walks.
 * `walk` handles its own errors.
 */
export function createFolderWalkScheduler(walk: () => Promise<void>): FolderWalkScheduler {
  let stopped = false
  let walking = false
  let changedWhileWalking = false
  let cooldownTimer: number | undefined

  const runCycle = async (): Promise<void> => {
    walking = true
    changedWhileWalking = false
    await walk()
    if (changedWhileWalking && !stopped) {
      changedWhileWalking = false
      await walk()
    }
    walking = false
    if (changedWhileWalking && !stopped) {
      cooldownTimer = window.setTimeout(() => {
        cooldownTimer = undefined
        void runCycle()
      }, FOLDER_WALK_COOLDOWN_MS)
    }
  }

  return {
    request() {
      // Why: restarting on each change could keep a large walk from ever finishing under a busy build.
      if (walking) {
        changedWhileWalking = true
        return
      }
      // The walk at the end of the cooldown also covers this change.
      if (!stopped && cooldownTimer === undefined) {
        void runCycle()
      }
    },
    stop() {
      stopped = true
      window.clearTimeout(cooldownTimer)
    }
  }
}
