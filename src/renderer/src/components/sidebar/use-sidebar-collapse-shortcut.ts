import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import { selectRailPageHidesWorkspaceList } from '@/components/app-rail/app-rail-layout'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { showTerminalShortcutCaptureNotification } from '@/lib/notifications/terminal-shortcut-capture-notification'
import { keybindingMatchesAction } from '../../../../shared/keybindings/matching'
import {
  ModifierDoubleTapDetector,
  toModifierDoubleTapEvent
} from '../../../../shared/keybindings/modifier-double-tap-detector'

type SidebarCollapseAction = 'sidebar.projects.toggleCollapse' | 'sidebar.bots.toggleCollapse'

function canToggleSidebarCollapse(actionId: SidebarCollapseAction): boolean {
  const state = useAppStore.getState()
  return (
    state.activeModal === 'none' &&
    // Why: a rail page hides the list (still mounted); folding it there would change a preference the user cannot see.
    !selectRailPageHidesWorkspaceList(state) &&
    !hasVisibleOverlay(
      actionId === 'sidebar.projects.toggleCollapse'
        ? { ignoreMatches: '[data-contextual-tour-panel="projects-collapse-all"]' }
        : undefined
    ) &&
    !document.querySelector('[data-shortcut-recorder-active]')
  )
}

export function useSidebarCollapseShortcut(
  actionId: SidebarCollapseAction,
  enabled: boolean,
  onToggle: () => void
): void {
  const toggle = useLatestHandler(onToggle)
  useEffect(() => {
    if (!enabled) {
      return
    }
    const doubleTapDetector = new ModifierDoubleTapDetector()
    const processDoubleTap = (event: KeyboardEvent) =>
      doubleTapDetector.process(
        toModifierDoubleTapEvent({
          type: event.type === 'keydown' ? 'keyDown' : 'keyUp',
          code: event.code,
          key: event.key,
          shift: event.shiftKey,
          control: event.ctrlKey,
          alt: event.altKey,
          meta: event.metaKey,
          isAutoRepeat: event.repeat
        }),
        Date.now()
      )
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.key === 'Process' ||
        event.getModifierState('AltGraph')
      ) {
        return
      }
      const detected = processDoubleTap(event)
      const input = detected ? { doubleTapModifier: detected.modifier } : event
      const { keybindings, settings } = useAppStore.getState()
      const platform = getShortcutPlatform()
      const context =
        event.target instanceof HTMLElement &&
        event.target.classList.contains('xterm-helper-textarea')
          ? 'terminal'
          : 'app'
      const terminalShortcutPolicy = settings?.terminalShortcutPolicy
      if (
        !keybindingMatchesAction(actionId, input, platform, keybindings, {
          context,
          terminalShortcutPolicy
        }) ||
        textFieldClaimsActionKey(event, actionId) ||
        !canToggleSidebarCollapse(actionId)
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (context === 'terminal' && (terminalShortcutPolicy ?? 'orca-first') === 'orca-first') {
        showTerminalShortcutCaptureNotification({ actionId, platform, keybindings })
      }
      toggle()
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      processDoubleTap(event)
    }
    const onBlur = (): void => doubleTapDetector.reset()
    addAppKeyListener('keydown', onKeyDown)
    addAppKeyListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    const unsubscribeGuestShortcut =
      actionId === 'sidebar.projects.toggleCollapse'
        ? window.api.ui.onToggleProjectsCollapse?.(() => {
            if (canToggleSidebarCollapse(actionId)) {
              toggle()
            }
          })
        : undefined
    return () => {
      unsubscribeGuestShortcut?.()
      removeAppKeyListener('keydown', onKeyDown)
      removeAppKeyListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [actionId, enabled, toggle])
}
