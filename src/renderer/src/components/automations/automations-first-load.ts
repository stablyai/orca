/**
 * The skeleton belongs to the first listing only, even one that failed. Any later refresh keeps the list mounted, so
 * the unchecked-host line, an open Remove confirmation and their focus are never swapped out mid-refresh.
 */
export function isAutomationsFirstLoadPending({
  isLoading,
  hasListItems,
  hasCompletedInitialLoad
}: {
  isLoading: boolean
  hasListItems: boolean
  hasCompletedInitialLoad: boolean
}): boolean {
  return isLoading && !hasListItems && !hasCompletedInitialLoad
}
