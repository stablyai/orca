export function shouldProcessPendingAutomationNavigation<T>(
  processPendingNavigation: boolean,
  pendingNavigation: T | null
): pendingNavigation is T {
  return processPendingNavigation && pendingNavigation !== null
}
