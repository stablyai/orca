// Why: work deferred for a stopped distro drains only when some probe sees it running. A distro
// started outside Orca (another app, a console) is seen by no Orca probe, so refused reads would
// keep saying "not running" indefinitely. `wsl --list --running` never boots a distro, so while
// work waits, list again on a slow, backing-off cadence.
export const WSL_DEFERRED_RECHECK_FIRST_MS = 30_000
export const WSL_DEFERRED_RECHECK_MAX_MS = 120_000

type RecheckDeps = {
  hasDeferredWork: () => boolean
  /** Lists running distros; a confirmed list drains the work for those running. */
  probe: () => Promise<unknown>
}

let timer: ReturnType<typeof setTimeout> | null = null
let delayMs = WSL_DEFERRED_RECHECK_FIRST_MS

function schedule(deps: RecheckDeps): void {
  timer = setTimeout(() => {
    timer = null
    if (!deps.hasDeferredWork()) {
      delayMs = WSL_DEFERRED_RECHECK_FIRST_MS
      return
    }
    void deps
      .probe()
      .catch(() => {})
      .finally(() => {
        if (timer === null && deps.hasDeferredWork()) {
          delayMs = Math.min(delayMs * 2, WSL_DEFERRED_RECHECK_MAX_MS)
          schedule(deps)
        }
      })
  }, delayMs)
  // A pending recheck must never keep the app (or a test worker) alive.
  timer.unref?.()
}

/** New deferred work: recheck within the first interval. One timer serves every distro, and a
 * pending one is kept so refusals arriving faster than it fires cannot postpone it forever. */
export function armWslDeferredRunningRecheck(deps: RecheckDeps): void {
  if (timer) {
    return
  }
  delayMs = WSL_DEFERRED_RECHECK_FIRST_MS
  schedule(deps)
}

/** Stops the recheck; for shutdown and tests. */
export function disposeWslDeferredRunningRecheck(): void {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  delayMs = WSL_DEFERRED_RECHECK_FIRST_MS
}
