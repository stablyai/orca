// One document, one counter: each lease call is newer than every earlier one from this document.
// Kept here, outside any component, so hooks only call the allocator.
let leaseSequence = 0

export function nextResourceViewLeaseSequence(): number {
  leaseSequence += 1
  return leaseSequence
}

/** A reply not back by then counts as lost; that attempt failed. */
export const LEASE_ACK_TIMEOUT_MS = 5_000
/** Waits before the 2nd and 3rd attempts; after the 3rd failure the view stays unowned until reopened. */
export const LEASE_RETRY_DELAYS_MS = [1_000, 4_000] as const

/**
 * Sends a lease call through the preload bridge. A missing or non-callable method, or one that throws
 * synchronously, rejects instead, so callers see it as an unconfirmed (or failed) call.
 */
export function callResourceViewLease(active: boolean, sequence: number): Promise<boolean> {
  try {
    const send: unknown = window.api?.memory?.setResourceViewActive
    if (typeof send !== 'function') {
      return Promise.reject(new Error('lease_bridge_unavailable'))
    }
    return Promise.resolve(window.api.memory.setResourceViewActive(active, sequence))
  } catch (error) {
    return Promise.reject(error)
  }
}

/**
 * Asks main for this view's Resources lease and calls `onConfirmed` once, only on main's explicit
 * acceptance. A rejected, failed or lost reply retries with a newer sequence, at most three attempts
 * in all. A late yes still confirms while it answers the most recent attempt (main applied that
 * sequence, so both agree), and stops any retry; a yes to an older attempt confirms nothing, since a
 * newer one has been sent. Returns a cancel.
 */
export function acquireResourceViewLease(
  onConfirmed: () => void,
  nextSequence: () => number
): () => void {
  let cancelled = false
  let confirmed = false
  let latestAttempt = -1
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const later = (run: () => void, ms: number): void => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      run()
    }, ms)
    timers.add(timer)
  }
  const clearTimers = (): void => {
    for (const timer of timers) {
      clearTimeout(timer)
    }
    timers.clear()
  }
  const attempt = (index: number): void => {
    if (cancelled || confirmed) {
      return
    }
    latestAttempt = index
    let settled = false
    const giveUp = (): void => {
      if (settled || cancelled || confirmed) {
        return
      }
      settled = true
      const delay = LEASE_RETRY_DELAYS_MS[index]
      if (delay !== undefined) {
        later(() => attempt(index + 1), delay)
      }
    }
    const accept = (): void => {
      if (cancelled || confirmed || index !== latestAttempt) {
        return
      }
      confirmed = true
      clearTimers()
      onConfirmed()
    }
    later(giveUp, LEASE_ACK_TIMEOUT_MS)
    callResourceViewLease(true, nextSequence()).then(
      (accepted) => (accepted === true ? accept() : giveUp()),
      giveUp
    )
  }
  attempt(0)
  return () => {
    cancelled = true
    clearTimers()
  }
}
