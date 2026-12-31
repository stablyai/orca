import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import { modifierFromKeyEvent } from '#shared/keybindings/modifier-double-tap-detector'
import { createKeyboardDoubleTapReader } from '@/hooks/app-commands/keyboard-double-tap-reader'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { SettingsStoreModel } from '../page/use-settings-store-model'
import type { SettingsInteractionController } from '../page/use-settings-interaction-controller'
import {
  SHORTCUTS_ESCAPE_CONFIRM_TOAST_ID,
  SHORTCUTS_ESCAPE_CONFIRM_WINDOW_MS
} from './settings-navigation-foundations'

export function useSettingsKeyboardNavigation(
  { activeSectionId, keybindings, settingsNavigationTarget }: SettingsStoreModel,
  {
    closeSettingsPageWithPromptGuard,
    searchInputRef,
    browseButtonRef,
    compact,
    navigationOpen,
    setNavigationOpen,
    shortcutsEscapeConfirmUntilRef
  }: SettingsInteractionController
): void {
  const [{ readKeyDown, readKeyUp, reset }] = useState(createKeyboardDoubleTapReader)
  const previousCompact = useRef(compact)
  useLayoutEffect(() => {
    const changed = previousCompact.current !== compact
    previousCompact.current = compact
    // Switching layouts unmounts the focused navigation control. Keep focus in the form if it survived.
    if (
      changed &&
      !settingsNavigationTarget &&
      document.activeElement === document.body &&
      !hasVisibleOverlay({ ignoreDismissed: true })
    ) {
      const target = compact ? browseButtonRef.current : searchInputRef.current
      target?.focus({ preventScroll: true })
    }
  }, [compact, settingsNavigationTarget, browseButtonRef, searchInputRef])

  useEffect(() => {
    const hasSearchOverlay = (): boolean =>
      hasVisibleOverlay({
        ignoreContaining: searchInputRef.current ?? undefined,
        ignoreDismissed: true
      })
    const shouldIgnoreKeyEvent = (event: KeyboardEvent): boolean =>
      event.defaultPrevented ||
      event.isComposing ||
      (modifierFromKeyEvent(event.code, event.key) !== null && hasSearchOverlay())

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (shouldIgnoreKeyEvent(event)) {
        reset()
        return
      }
      const input = searchInputRef.current
      const detected = readKeyDown(event)
      const shortcutInput = detected ? { doubleTapModifier: detected.modifier } : event
      if (
        keybindingMatchesAction(
          'settings.search',
          shortcutInput,
          getShortcutPlatform(),
          keybindings
        )
      ) {
        if (!detected && hasSearchOverlay()) {
          return
        }
        if (compact && !navigationOpen) {
          event.preventDefault()
          setNavigationOpen(true)
        }
        if (input) {
          event.preventDefault()
          input.focus()
          input.select()
        }
        return
      }
      if (event.key !== 'Escape' || hasVisibleOverlay()) {
        return
      }
      if (input?.value) {
        event.preventDefault()
        useAppStore.getState().setSettingsSearchQuery('')
        input.focus()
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

    const handleKeyUp = (event: KeyboardEvent): void => {
      if (shouldIgnoreKeyEvent(event)) {
        reset()
        return
      }
      readKeyUp(event)
    }

    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('keyup', handleKeyUp)
    window.addEventListener('blur', reset)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('keyup', handleKeyUp)
      window.removeEventListener('blur', reset)
    }
  }, [
    activeSectionId,
    closeSettingsPageWithPromptGuard,
    shortcutsEscapeConfirmUntilRef,
    keybindings,
    searchInputRef,
    compact,
    navigationOpen,
    setNavigationOpen,
    readKeyDown,
    readKeyUp,
    reset
  ])
}
