import type React from 'react'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import type { KeybindingOverrides } from '../../../../../../shared/keybindings/types'

export type OpenExplorerSearchOptions = string | { select?: boolean; includePattern?: string }

function isBlockedSearchShortcutEvent(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.key === 'Process') {
    return true
  }
  if (
    event.target instanceof Element &&
    event.target.closest('[data-shortcut-recorder-active]') !== null
  ) {
    return true
  }
  return hasVisibleOverlay({ ignoreDismissed: true })
}

function getFocusedRightPanelElement(
  target: EventTarget | null,
  container: HTMLDivElement | null
): Element | null {
  const active = document.activeElement
  const el =
    active instanceof Element && active !== document.body && active !== document.documentElement
      ? active
      : target instanceof Element
        ? target
        : null
  if (!el) {
    return null
  }
  if (
    container?.contains(el) ||
    el.closest('[data-right-sidebar-open]') !== null ||
    el.closest('[data-orca-explorer-shell]') === container
  ) {
    return el
  }
  return null
}

/** Opens and selects explorer search on Mod+F while focus is anywhere inside the right panel. */
export function tryHandleFileExplorerFindShortcut(args: {
  event: KeyboardEvent
  platform: NodeJS.Platform
  keybindings: KeybindingOverrides
  containerRef: React.RefObject<HTMLDivElement | null>
  onOpenSearch?: (options?: OpenExplorerSearchOptions) => void
}): boolean {
  const { event, platform, keybindings, containerRef, onOpenSearch } = args
  // This runs on every keydown in the window. Only scan for overlays on a matching shortcut.
  if (
    !onOpenSearch ||
    !keybindingMatchesAction('page.search', event, platform, keybindings) ||
    isBlockedSearchShortcutEvent(event)
  ) {
    return false
  }
  const focused = getFocusedRightPanelElement(event.target, containerRef.current)
  if (!focused) {
    return false
  }
  if (isEditableTarget(focused) && !focused.hasAttribute('data-file-search-input')) {
    return false
  }
  event.preventDefault()
  event.stopImmediatePropagation()
  if (!event.repeat) {
    onOpenSearch({ select: true })
  }
  return true
}

/** Opens explorer search on `/` or any unmodified printable character while focus is in the tree. */
export function tryHandleFileExplorerSearchShortcut(
  event: KeyboardEvent,
  onOpenSearch?: (options?: OpenExplorerSearchOptions) => void
): boolean {
  if (
    !onOpenSearch ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.key.length !== 1 ||
    event.key === ' ' ||
    isBlockedSearchShortcutEvent(event)
  ) {
    return false
  }
  event.preventDefault()
  if (event.key === '/') {
    onOpenSearch()
  } else {
    onOpenSearch(event.key)
  }
  return true
}
