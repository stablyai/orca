import { useEffect } from 'react'
import { toast } from 'sonner'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { translate } from '@/i18n/i18n'
import type { SettingsStoreModel } from './use-settings-store-model'
import type { SettingsInteractionController } from './use-settings-interaction-controller'
import {
  SHORTCUTS_ESCAPE_CONFIRM_TOAST_ID,
  SHORTCUTS_ESCAPE_CONFIRM_WINDOW_MS
} from '../navigation/settings-navigation-foundations'

/** Inline search results live in the drawer; they never own Escape or block the search shortcut. */
export const SETTINGS_SEARCH_RESULTS_SELECTOR = '[data-settings-search-results]'
const COMPACT_OVERLAY_FILTER = { ignoreSelector: SETTINGS_SEARCH_RESULTS_SELECTOR }

/**
 * Settings' page-level keys. Escape is arbitrated here only: IME and real popups first, then one
 * compact drawer dismissal, then today's Shortcuts double-press and Settings exit.
 */
export function useSettingsKeyboardEffects(
  model: Pick<SettingsStoreModel, 'activeSectionId' | 'keybindings'>,
  interactions: Pick<
    SettingsInteractionController,
    | 'closeSettingsPageWithPromptGuard'
    | 'navDrawerRef'
    | 'searchInputRef'
    | 'shortcutsEscapeConfirmUntilRef'
  >
): void {
  const { activeSectionId, keybindings } = model
  const {
    closeSettingsPageWithPromptGuard,
    navDrawerRef,
    searchInputRef,
    shortcutsEscapeConfirmUntilRef
  } = interactions

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) {
        return
      }
      // IME composition owns Escape; ordinary controls may close Settings.
      if (event.isComposing) {
        return
      }
      // Nested overlays own Escape before page navigation.
      if (hasVisibleOverlay(COMPACT_OVERLAY_FILTER)) {
        return
      }
      const drawer = navDrawerRef.current
      // Compact: a held Escape closes the drawer once; its auto-repeat must not then close Settings.
      if (event.repeat && drawer?.isCompact()) {
        return
      }
      if (drawer?.isOpen()) {
        event.preventDefault()
        drawer.close('escape')
        return
      }
      // Wide keeps today's check (visible inline results block exit); compact results only exist in the drawer.
      if (!drawer?.isCompact() && hasVisibleOverlay()) {
        return
      }
      if (activeSectionId === 'shortcuts') {
        event.preventDefault()
        const now = Date.now()
        if (now <= shortcutsEscapeConfirmUntilRef.current) {
          shortcutsEscapeConfirmUntilRef.current = 0
          toast.dismiss(SHORTCUTS_ESCAPE_CONFIRM_TOAST_ID)
          void closeSettingsPageWithPromptGuard()
          return
        }
        shortcutsEscapeConfirmUntilRef.current = now + SHORTCUTS_ESCAPE_CONFIRM_WINDOW_MS
        toast.info(
          translate(
            'auto.components.settings.Settings.acc7bbdefd',
            'Press ESC again to exit settings'
          ),
          {
            id: SHORTCUTS_ESCAPE_CONFIRM_TOAST_ID,
            duration: SHORTCUTS_ESCAPE_CONFIRM_WINDOW_MS,
            className: 'whitespace-nowrap'
          }
        )
        return
      }
      void closeSettingsPageWithPromptGuard()
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [
    activeSectionId,
    closeSettingsPageWithPromptGuard,
    navDrawerRef,
    shortcutsEscapeConfirmUntilRef
  ])

  useEffect(() => {
    const handleFindShortcut = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) {
        return
      }
      if (!keybindingMatchesAction('settings.search', event, getShortcutPlatform(), keybindings)) {
        return
      }
      const drawer = navDrawerRef.current
      if (drawer?.isCompact()) {
        // A real popup keeps the key; otherwise every press opens the drawer and refocuses search.
        if (hasVisibleOverlay(COMPACT_OVERLAY_FILTER)) {
          return
        }
        event.preventDefault()
        drawer.requestSearchFocus()
        return
      }
      const input = searchInputRef.current
      if (!input) {
        return
      }
      event.preventDefault()
      input.focus()
      input.select()
    }

    document.addEventListener('keydown', handleFindShortcut)
    return () => document.removeEventListener('keydown', handleFindShortcut)
  }, [keybindings, navDrawerRef, searchInputRef])
}
