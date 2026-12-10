import { useEffect } from 'react'
import { toast } from 'sonner'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { translate } from '@/i18n/i18n'
import {
  SHORTCUTS_ESCAPE_CONFIRM_TOAST_ID,
  SHORTCUTS_ESCAPE_CONFIRM_WINDOW_MS
} from '../navigation/settings-navigation-foundations'

/** Escape closes Settings, unless an overlay or the live view behind the window owns it. */
export function useSettingsEscapeClose(
  activeSectionId: string,
  closeSettingsPageWithPromptGuard: () => Promise<void>,
  shortcutsEscapeConfirmUntilRef: React.MutableRefObject<number>
): void {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) {
        return
      }
      // Nested overlays own Escape before page navigation.
      if (hasVisibleOverlay()) {
        return
      }
      // IME composition owns Escape; ordinary controls may close Settings.
      if (event.isComposing) {
        return
      }
      // Settings floats over a live view; Escape there (terminal, editor) belongs to that view.
      const target = event.target
      if (
        target instanceof Element &&
        target !== document.body &&
        !target.closest('[data-settings-window], .settings-view-shell')
      ) {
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
  }, [activeSectionId, closeSettingsPageWithPromptGuard, shortcutsEscapeConfirmUntilRef])
}
