import { createContext, useCallback, useContext, useLayoutEffect, useRef } from 'react'
import { createKeyboardDoubleTapReader } from '@/hooks/app-commands/keyboard-double-tap-reader'
import { getKeybindingContext } from '@/lib/app-commands/app-command-handlers'
import { currentWindowProjectScope } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { selectRailPageHidesWorkspaceList } from '@/components/app-rail/app-rail-layout'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { showTerminalShortcutCaptureNotification } from '@/lib/notifications/terminal-shortcut-capture-notification'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import { getRenderedProjectCollapseKeys } from '../listing/project-collapse-all'
import { computeUnmountedSidebarRows } from '../listing/visible-worktrees'

const ACTION_ID = 'sidebar.projects.toggleCollapse'

type Toggle = () => void
type RegisterToggle = (toggle: Toggle | null) => () => void
type ProjectsShortcut = {
  // Undefined until the list mounts, null when the mounted list has no eligible headers.
  toggle?: Toggle | null
  pending: number
  replayed?: Toggle
}

export const ProjectsShortcutContext = createContext<RegisterToggle | null>(null)

export function useProjectsCollapseShortcut(enabled: boolean, onToggle: Toggle): void {
  const register = useContext(ProjectsShortcutContext)
  useLayoutEffect(() => register?.(enabled ? onToggle : null), [register, enabled, onToggle])
}

function canToggleProjects(shortcut: ProjectsShortcut): boolean {
  const state = useAppStore.getState()
  return (
    shortcut.toggle !== null &&
    state.activeModal === 'none' &&
    !selectRailPageHidesWorkspaceList(state) &&
    !hasVisibleOverlay({ ignoreMatches: '[data-contextual-tour-panel="projects-collapse-all"]' }) &&
    !document.querySelector('[data-shortcut-recorder-active]') &&
    (shortcut.toggle !== undefined ||
      (state.groupBy === 'repo' &&
        !currentWindowProjectScope() &&
        getRenderedProjectCollapseKeys(computeUnmountedSidebarRows()).length > 0))
  )
}

export function useProjectsShortcutGate(enabled: boolean): RegisterToggle {
  const shortcut = useRef<ProjectsShortcut>({ pending: 0 })
  useLayoutEffect(() => {
    if (!enabled) {
      return
    }
    const onToggle = () => {
      const state = shortcut.current
      if (state.toggle) {
        state.toggle()
      } else {
        // Two toggles expand a mixed list. Further pairs leave the same final direction.
        state.pending = state.pending === 1 ? 2 : 1
      }
    }
    const { readKeyDown, readKeyUp, reset } = createKeyboardDoubleTapReader()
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
      const detected = readKeyDown(event)
      const input = detected ? { doubleTapModifier: detected.modifier } : event
      const { keybindings, settings } = useAppStore.getState()
      const platform = getShortcutPlatform()
      const context = getKeybindingContext(event.target)
      const terminalShortcutPolicy = settings?.terminalShortcutPolicy
      if (
        !keybindingMatchesAction(ACTION_ID, input, platform, keybindings, {
          context,
          terminalShortcutPolicy
        }) ||
        textFieldClaimsActionKey(event, ACTION_ID) ||
        !canToggleProjects(shortcut.current)
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (context === 'terminal' && (terminalShortcutPolicy ?? 'orca-first') === 'orca-first') {
        showTerminalShortcutCaptureNotification({ actionId: ACTION_ID, platform, keybindings })
      }
      onToggle()
    }
    addAppKeyListener('keydown', onKeyDown)
    addAppKeyListener('keyup', readKeyUp)
    window.addEventListener('blur', reset)
    const unsubscribeGuestShortcut = window.api.ui.onToggleProjectsCollapse?.(() => {
      if (canToggleProjects(shortcut.current)) {
        onToggle()
      }
    })
    return () => {
      unsubscribeGuestShortcut?.()
      removeAppKeyListener('keydown', onKeyDown)
      removeAppKeyListener('keyup', readKeyUp)
      window.removeEventListener('blur', reset)
    }
  }, [enabled])
  return useCallback((toggle: Toggle | null) => {
    const state = shortcut.current
    state.toggle = toggle
    if (!toggle) {
      state.pending = 0
      state.replayed = undefined
    } else if (state.pending && toggle !== state.replayed) {
      // Wait for the new rendered direction before replaying another press, including in StrictMode.
      state.pending -= 1
      state.replayed = state.pending ? toggle : undefined
      toggle()
    }
    return () => {
      state.toggle = undefined
    }
  }, [])
}
