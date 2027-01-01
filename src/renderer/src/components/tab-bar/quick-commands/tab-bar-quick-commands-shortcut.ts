import { useEffect } from 'react'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import type { KeybindingContext, KeybindingInput } from '#shared/keybindings/types'
import {
  ModifierDoubleTapDetector,
  toModifierDoubleTapEvent
} from '#shared/keybindings/modifier-double-tap-detector'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { TOGGLE_QUICK_COMMANDS_MENU_EVENT } from '@/lib/terminal/quick-commands/quick-commands-menu-events'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'

type UseTabBarQuickCommandsShortcutParams = {
  isFocused: boolean
  menuOpen: boolean
  onOpenChange: (next: boolean) => void
  /** False when the menu's trigger is hidden; the shortcut then leaves the keystroke alone. */
  canOpen?: () => boolean
}

function targetHasClass(target: EventTarget | null, className: string): boolean {
  const classList = (target as { classList?: { contains?: (value: string) => boolean } } | null)
    ?.classList
  return typeof classList?.contains === 'function' && classList.contains(className)
}

function targetMatchesClosest(target: EventTarget | null, selector: string): boolean {
  const closest = (target as { closest?: (value: string) => unknown } | null)?.closest
  return typeof closest === 'function' && Boolean(closest.call(target, selector))
}

function getQuickCommandsShortcutContext(target: EventTarget | null): KeybindingContext {
  return targetHasClass(target, 'xterm-helper-textarea') ? 'terminal' : 'app'
}

export function useTabBarQuickCommandsShortcut({
  isFocused,
  menuOpen,
  onOpenChange,
  canOpen
}: UseTabBarQuickCommandsShortcutParams): void {
  const keybindings = useAppStoreKey('keybindings')
  const terminalShortcutPolicy = useAppStoreKey(
    'settings',
    (settings) => settings?.terminalShortcutPolicy ?? 'orca-first'
  )
  const terminalFirstShortcutExceptions = useAppStoreKey(
    'settings',
    (settings) => settings?.terminalFirstShortcutExceptions
  )
  const activeView = useAppStoreKey('activeView')

  // Why: every strip stays mounted for stable layout, but only the visible focused group owns shortcuts.
  useEffect(() => {
    if (!isFocused || activeView !== 'terminal') {
      return
    }
    const platform = getShortcutPlatform()
    const doubleTapDetector = new ModifierDoubleTapDetector()
    const matchesShortcut = (input: KeybindingInput, target: EventTarget | null): boolean => {
      const context = getQuickCommandsShortcutContext(target)
      return keybindingMatchesAction('tab.openQuickCommandsMenu', input, platform, keybindings, {
        context,
        terminalShortcutPolicy,
        terminalFirstShortcutExceptions
      })
    }
    const toggleMenu = (e: KeyboardEvent): void => {
      if (!menuOpen && canOpen?.() === false) {
        return
      }
      e.preventDefault()
      e.stopImmediatePropagation()
      onOpenChange(!menuOpen)
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (targetMatchesClosest(e.target, '[data-shortcut-recorder-active]')) {
        doubleTapDetector.reset()
        return
      }
      const detected = doubleTapDetector.process(
        toModifierDoubleTapEvent({
          type: 'keyDown',
          code: e.code,
          key: e.key,
          shift: e.shiftKey,
          control: e.ctrlKey,
          alt: e.altKey,
          meta: e.metaKey,
          isAutoRepeat: e.repeat
        }),
        Date.now()
      )
      if (detected) {
        if (matchesShortcut({ doubleTapModifier: detected.modifier }, e.target)) {
          toggleMenu(e)
        }
        return
      }
      if (e.repeat) {
        return
      }
      if (
        !matchesShortcut(
          {
            key: e.key,
            code: e.code,
            altKey: e.altKey,
            metaKey: e.metaKey,
            ctrlKey: e.ctrlKey,
            shiftKey: e.shiftKey
          },
          e.target
        )
      ) {
        return
      }
      toggleMenu(e)
    }
    const onKeyUp = (e: KeyboardEvent): void => {
      if (targetMatchesClosest(e.target, '[data-shortcut-recorder-active]')) {
        doubleTapDetector.reset()
        return
      }
      doubleTapDetector.process(
        toModifierDoubleTapEvent({
          type: 'keyUp',
          code: e.code,
          key: e.key,
          shift: e.shiftKey,
          control: e.ctrlKey,
          alt: e.altKey,
          meta: e.metaKey
        }),
        Date.now()
      )
    }
    const onBlur = (): void => doubleTapDetector.reset()
    addAppKeyListener('keydown', onKeyDown)
    addAppKeyListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      removeAppKeyListener('keydown', onKeyDown)
      removeAppKeyListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [
    activeView,
    canOpen,
    isFocused,
    keybindings,
    menuOpen,
    onOpenChange,
    terminalShortcutPolicy,
    terminalFirstShortcutExceptions
  ])

  useEffect(() => {
    if (!isFocused || activeView !== 'terminal') {
      return
    }
    const onToggleQuickCommandsMenu = (): void => {
      if (!menuOpen && canOpen?.() === false) {
        return
      }
      onOpenChange(!menuOpen)
    }
    window.addEventListener(TOGGLE_QUICK_COMMANDS_MENU_EVENT, onToggleQuickCommandsMenu)
    return () => {
      window.removeEventListener(TOGGLE_QUICK_COMMANDS_MENU_EVENT, onToggleQuickCommandsMenu)
    }
  }, [activeView, canOpen, isFocused, menuOpen, onOpenChange])

  // Why: the menu stays mounted after its group loses focus or its workspace hides, so it must not keep targeting that group.
  useEffect(() => {
    if (!isFocused && menuOpen) {
      onOpenChange(false)
    }
  }, [isFocused, menuOpen, onOpenChange])
}
