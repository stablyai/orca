import { useEffect, type RefObject } from 'react'
import type { KeybindingOverrides } from '../../../../../../shared/keybindings/types'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  isMarkdownPreviewFindShortcut,
  isMarkdownPreviewReplaceShortcut
} from '../../markdown-preview/search/markdown-preview-search'

/** Find, Replace and Escape for a rich editor's search bar, while focus is inside the editor. */
export function useRichMarkdownSearchShortcuts({
  enabled,
  rootRef,
  searchInputRef,
  isSearchOpen,
  keybindings,
  openSearch,
  openReplace,
  closeSearch
}: {
  enabled: boolean
  rootRef: RefObject<HTMLDivElement | null>
  searchInputRef: RefObject<HTMLInputElement | null>
  isSearchOpen: boolean
  keybindings: KeybindingOverrides | undefined
  openSearch: () => void
  openReplace: () => void
  closeSearch: () => void
}): void {
  useEffect(() => {
    if (!enabled) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      const root = rootRef.current
      if (!root || isImeOwnedKeyboardEvent(event)) {
        return
      }

      const target = event.target
      const targetInsideEditor = target instanceof Node && root.contains(target)
      const platform = getShortcutPlatform()
      const openFromShortcut = !targetInsideEditor
        ? null
        : isMarkdownPreviewFindShortcut(event, platform, keybindings)
          ? openSearch
          : isMarkdownPreviewReplaceShortcut(event, platform, keybindings)
            ? openReplace
            : null
      if (openFromShortcut) {
        event.preventDefault()
        event.stopPropagation()
        openFromShortcut()
        return
      }

      if (
        event.key === 'Escape' &&
        isSearchOpen &&
        (targetInsideEditor || target === searchInputRef.current)
      ) {
        event.preventDefault()
        event.stopPropagation()
        closeSearch()
      }
    }

    addAppKeyListener('keydown', handleKeyDown)
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [
    closeSearch,
    enabled,
    isSearchOpen,
    keybindings,
    openReplace,
    openSearch,
    rootRef,
    searchInputRef
  ])
}
