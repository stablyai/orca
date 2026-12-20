import { useEffect } from 'react'

/**
 * A user's explicit open of a screen (a tap, or a route pushed with `openIntent`), waiting for that
 * screen's first read, which may start a stopped WSL distro. Document-scoped: a shell remount
 * (reclaim, page fault, generation swap) starts empty, so its reads stay passive (E9). The opened
 * mount ends it (`useUserOpenRead`), so an open whose read never ran cannot wake a later refocus.
 */
const pending = new Set<string>()

export function userOpenKey(surface: string, worktreeId: string, detail = ''): string {
  return `${surface}\0${worktreeId}\0${detail}`
}

export function noteUserOpen(key: string): void {
  pending.add(key)
}

/** True once per noted open: the first read it causes wakes, and later ones stay passive. */
export function takeUserOpen(key: string): boolean {
  return pending.delete(key)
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
