/** Whether a run starts open: a failure opens it unless the setting collapses every run by default. */
export function mobileNativeChatToolRunInitialOpen(
  failedCallCount: number,
  collapseByDefault: boolean
): boolean {
  return !collapseByDefault && failedCallCount > 0
}

/** Whether steps list directly: an expanded turn does so, unless the setting keeps runs collapsed. */
export function mobileNativeChatToolRunFlat(flat: boolean, collapseByDefault: boolean): boolean {
  return flat && !collapseByDefault
}
