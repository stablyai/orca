import { isPageDocumentNavigationStart } from './browser-page-webview-navigation-handlers'

/** A committed page load awaiting its first history write; titleless pages only get one on settle. */
export function createPendingHistoryVisit() {
  let pendingRevision: number | null = null
  const clear = (): void => {
    pendingRevision = null
  }
  return {
    clear,
    // A new main-frame load can supersede the pending visit before the revision advances.
    clearOnPageStart(event: Electron.DidStartNavigationEvent): void {
      if (isPageDocumentNavigationStart(event)) {
        clear()
      }
    },
    mark(navigationRevision: number): void {
      pendingRevision = navigationRevision
    },
    keepOnlyRevision(navigationRevision: number): void {
      if (pendingRevision !== navigationRevision) {
        clear()
      }
    },
    take(navigationRevision: number): boolean {
      if (pendingRevision !== navigationRevision) {
        return false
      }
      clear()
      return true
    }
  }
}
