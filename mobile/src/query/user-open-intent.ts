/**
 * A user's explicit open of a screen (a tap, or a route pushed with `openIntent`), waiting for that
 * screen's first read, which may start a stopped WSL distro. Document-scoped: a shell remount
 * (reclaim, page fault, generation swap) starts empty, so its reads stay passive (E9).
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
