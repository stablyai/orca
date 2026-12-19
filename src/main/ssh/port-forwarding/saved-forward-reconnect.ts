export type SavedForwardReconnectDeps = {
  /** Milliseconds until the host's next retry, or null when nothing is left to retry. */
  retryDelayMs: (targetId: string) => number | null
  restore: (targetId: string) => Promise<void>
}

// Guards against a spin when a restore returns without moving its retry time.
const MIN_RETRY_DELAY_MS = 5_000

/** Retries a host's dropped forwards on a timer; restores are otherwise only triggered by traffic. */
export function createSavedForwardReconnect({ retryDelayMs, restore }: SavedForwardReconnectDeps) {
  // One entry per host, waiting (timer) or restoring (no timer). Cancel drops it.
  const hosts = new Map<string, { timer?: ReturnType<typeof setTimeout> }>()

  function cancel(targetId: string): void {
    clearTimeout(hosts.get(targetId)?.timer)
    hosts.delete(targetId)
  }

  function schedule(targetId: string): void {
    const current = hosts.get(targetId)
    // A restore in flight reschedules when it settles.
    if (current && !current.timer) {
      return
    }
    cancel(targetId)
    const delay = retryDelayMs(targetId)
    if (delay === null) {
      return
    }
    const host: { timer?: ReturnType<typeof setTimeout> } = {}
    hosts.set(targetId, host)
    host.timer = setTimeout(
      () => {
        host.timer = undefined
        void restore(targetId)
          .catch((error: unknown) => {
            console.warn(`[ssh] Port forward retry failed for ${targetId}:`, error)
          })
          .finally(() => {
            // A cancel, or a cancel and newer schedule, during the restore owns the host now.
            if (hosts.get(targetId) === host) {
              hosts.delete(targetId)
              schedule(targetId)
            }
          })
      },
      Math.max(delay, MIN_RETRY_DELAY_MS)
    )
    // Pending retries must not hold the process open.
    host.timer.unref?.()
  }

  return { schedule, cancel }
}
