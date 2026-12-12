import { useCallback, useEffect } from 'react'
import type React from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { APP_MENU_PASTE_EVENT } from '@/lib/clipboard/menu/app-menu-paste'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { InlineInput } from '../mutations/file-explorer-inline-input-row'
import { shouldIgnoreFileExplorerKeyTarget } from './file-explorer-key-target'

/** Focus scope shared by the keydown router and the app-menu paste bridge (Radix portaled rows included). */
export function useFileExplorerFocusInExplorer(
  containerRef: React.RefObject<HTMLDivElement | null>
): () => boolean {
  return useCallback((): boolean => {
    const el = document.activeElement
    if (!el || !containerRef.current) {
      return false
    }
    if (containerRef.current.contains(el)) {
      return true
    }
    // Fallback: Radix portaled nodes or timing quirks — shell is marked explicitly.
    return (
      el instanceof Element && el.closest('[data-orca-explorer-shell]') === containerRef.current
    )
  }, [containerRef])
}

type UseFileExplorerAppMenuPasteOpts = {
  focusInExplorer: () => boolean
  inlineInputRef: React.RefObject<InlineInput | null>
  onPasteShortcutRef: React.RefObject<() => void>
}

/** Claim mac ⌘V, forwarded as an app-menu event, while the explorer owns focus; other targets keep their paste. */
export function useFileExplorerAppMenuPaste({
  focusInExplorer,
  inlineInputRef,
  onPasteShortcutRef
}: UseFileExplorerAppMenuPasteOpts): void {
  const rightSidebarOpen = useAppStoreKey('rightSidebarOpen')
  const rightSidebarTab = useAppStoreKey('rightSidebarTab')
  const rightSidebarExplorerView = useAppStoreKey('rightSidebarExplorerView')

  useEffect(() => {
    // The web client never sees the app-menu paste IPC, so it skips the ownership race.
    if (isWebClientLocation()) {
      return
    }
    const onAppMenuPaste = (event: Event): void => {
      // Same ownership gates as the paste keybinding; editable targets keep their native paste.
      if (
        !rightSidebarOpen ||
        rightSidebarTab !== 'explorer' ||
        rightSidebarExplorerView !== 'files'
      ) {
        return
      }
      if (inlineInputRef.current) {
        return
      }
      if (!focusInExplorer() || shouldIgnoreFileExplorerKeyTarget(document.activeElement)) {
        return
      }
      event.preventDefault()
      onPasteShortcutRef.current()
    }
    window.addEventListener(APP_MENU_PASTE_EVENT, onAppMenuPaste)
    return () => window.removeEventListener(APP_MENU_PASTE_EVENT, onAppMenuPaste)
  }, [
    rightSidebarOpen,
    rightSidebarTab,
    rightSidebarExplorerView,
    focusInExplorer,
    inlineInputRef,
    onPasteShortcutRef
  ])
}
