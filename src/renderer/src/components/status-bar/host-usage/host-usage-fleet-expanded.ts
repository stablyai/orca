/** Which fleet sections of the host usage popover are open; kept for this window's lifetime. */
const expanded = new Set<string>()

export function isHostUsageSectionOpen(key: string): boolean {
  return expanded.has(key)
}

export function setHostUsageSectionOpen(key: string, open: boolean): void {
  if (open) {
    expanded.add(key)
  } else {
    expanded.delete(key)
  }
}
