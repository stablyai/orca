let pendingRestore: Promise<void> | null = null

/** Registers the in-flight startup cookie/proxy restore so first browser tab loads await it. */
export function setPendingBrowserSessionsReadyForRestoredTabs(promise: Promise<void>): void {
  pendingRestore = promise
  void promise.finally(() => {
    if (pendingRestore === promise) {
      pendingRestore = null
    }
  })
}

/** Non-null only while startup cookie/proxy preparation is still in flight. */
export function getPendingBrowserSessionsReadyForRestoredTabs(): Promise<void> | null {
  return pendingRestore
}
