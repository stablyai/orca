import { useEffect } from 'react'

/**
 * A user's explicit open of a screen (a tap, or a route pushed with `openIntent`), waiting for that
 * screen's first read, which may start a stopped WSL distro. Document-scoped: a shell remount
 * (reclaim, page fault, generation swap) starts empty, so its reads stay passive (E9). The opened
 * mount ends it (`useUserOpenRead`), and it lapses after `USER_OPEN_WINDOW_MS` like desktop's
 * workspace-switch window, so an open whose read never ran cannot wake a later refocus.
 */
const pending = new Map<string, number>()

/** How recent an open must be for the read it causes to count as that open. */
export const USER_OPEN_WINDOW_MS = 10_000

export function userOpenKey(surface: string, worktreeId: string, detail = ''): string {
  return `${surface}\0${worktreeId}\0${detail}`
}

export function noteUserOpen(key: string): void {
  pending.set(key, Date.now())
}

/** True once per noted open: the first read it causes wakes, and later ones stay passive. */
export function takeUserOpen(key: string): boolean {
  const notedAt = pending.get(key)
  pending.delete(key)
  return notedAt !== undefined && Date.now() - notedAt <= USER_OPEN_WINDOW_MS
}

/**
 * Call right after the opened mount's query hook: its subscribe effect runs first and its first read
 * takes the open; whatever is left (fresh data, a disabled read) ends here, and on unmount.
 */
export function useUserOpenRead(key: string, enabled: boolean): void {
  useEffect(() => {
    if (enabled) {
      pending.delete(key)
    }
  }, [key, enabled])
  useEffect(() => () => void pending.delete(key), [key])
}

/**
 * For a screen's own effect read: true for the first read after a noted open of `key`, or the first
 * after each Retry or Refresh (`nonce` > 0). A reconnect re-reading the same nonce stays passive.
 */
export function takeReadWake(lastNonce: { current: number }, key: string, nonce: number): boolean {
  const retried = nonce > 0 && nonce !== lastNonce.current
  lastNonce.current = nonce
  return takeUserOpen(key) || retried
}
