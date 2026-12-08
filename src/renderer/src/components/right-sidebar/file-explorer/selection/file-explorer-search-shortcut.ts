import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'

/** Opens explorer search on `/` or any unmodified printable character while focus is in the tree. */
export function tryHandleFileExplorerSearchShortcut(
  event: KeyboardEvent,
  onOpenSearch?: (seed?: string) => void
): boolean {
  if (
    !onOpenSearch ||
    event.defaultPrevented ||
    event.isComposing ||
    event.key === 'Process' ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey
  ) {
    return false
  }
  if (
    event.target instanceof Element &&
    event.target.closest('[data-shortcut-recorder-active]') !== null
  ) {
    return false
  }
  if (hasVisibleOverlay({ ignoreDismissed: true })) {
    return false
  }
  if (event.key === '/') {
    event.preventDefault()
    onOpenSearch()
    return true
  }
  if (event.key.length === 1 && event.key !== ' ') {
    event.preventDefault()
    onOpenSearch(event.key)
    return true
  }
  return false
}
