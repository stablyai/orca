import { createContext, useCallback, useContext, useLayoutEffect, useRef } from 'react'
import { createKeyboardDoubleTapReader } from '@/hooks/app-commands/keyboard-double-tap-reader'
import { getKeybindingContext } from '@/lib/app-commands/app-command-handlers'
import { currentWindowProjectScope } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { selectRailPageHidesWorkspaceList } from '@/components/app-rail/app-rail-layout'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { showTerminalShortcutCaptureNotification } from '@/lib/notifications/terminal-shortcut-capture-notification'
import { isProjectGroupHeaderKey } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import {
  areAllProjectsCollapsed,
  getRenderedProjectCollapseKeys,
  setProjectKeysCollapsed
} from '../listing/project-collapse-all'
import { cancelPendingProjectsReveal } from '../navigation/pending-reveal-inputs'
import { computeUnmountedSidebarRows } from '../listing/visible-worktrees'

const ACTION_ID = 'sidebar.projects.toggleCollapse'

type Toggle = () => void
type RegisterToggle = (toggle: Toggle | null) => () => void

export const ProjectsShortcutContext = createContext<RegisterToggle | null>(null)

export function useProjectsCollapseShortcut(enabled: boolean, onToggle: Toggle): void {
  const register = useContext(ProjectsShortcutContext)
  useLayoutEffect(() => register?.(enabled ? onToggle : null), [register, enabled, onToggle])
}

function resolveProjectsToggle(mounted: Toggle | null | undefined): Toggle | null {
  const state = useAppStore.getState()
  if (
    mounted === null ||
    state.activeModal !== 'none' ||
    selectRailPageHidesWorkspaceList(state) ||
    hasVisibleOverlay({ ignoreMatches: '[data-contextual-tour-panel="projects-collapse-all"]' }) ||
    document.querySelector('[data-shortcut-recorder-active]')
  ) {
    return null
  }
  if (mounted) {
    return mounted
  }
  if (state.groupBy !== 'repo' || currentWindowProjectScope()) {
    return null
  }
  // The list may mount with a different host filter, or never mount at all.
  const keys = getRenderedProjectCollapseKeys(computeUnmountedSidebarRows())
  if (!keys.length) {
    return null
  }
  const { collapsedGroups } = state
  const collapse = !areAllProjectsCollapsed(keys, collapsedGroups)
  // Expand includes nested projects hidden by their parent, still within the current filters.
  if (!collapse && keys.some(isProjectGroupHeaderKey)) {
    const expanded = new Set([...collapsedGroups].filter((key) => !isProjectGroupHeaderKey(key)))
    keys.push(...getRenderedProjectCollapseKeys(computeUnmountedSidebarRows(expanded)))
  }
  return () => {
    void appStoreActions.recordFeatureInteraction('projects-collapse-all')
    if (collapse) {
      cancelPendingProjectsReveal()
    }
    const current = useAppStore.getState().collapsedGroups
    appStoreActions.setCollapsedGroups(setProjectKeysCollapsed(current, keys, collapse))
  }
}

export function useProjectsShortcutGate(enabled: boolean): RegisterToggle {
  // Undefined until the list mounts, null when the mounted list has no eligible headers.
  const shortcut = useRef<Toggle | null | undefined>(undefined)
  useLayoutEffect(() => {
    if (!enabled) {
      return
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
        textFieldClaimsActionKey(event, ACTION_ID)
      ) {
        return
      }
      const toggle = resolveProjectsToggle(shortcut.current)
      if (!toggle) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (context === 'terminal' && (terminalShortcutPolicy ?? 'orca-first') === 'orca-first') {
        showTerminalShortcutCaptureNotification({ actionId: ACTION_ID, platform, keybindings })
      }
      toggle()
    }
    addAppKeyListener('keydown', onKeyDown)
    addAppKeyListener('keyup', readKeyUp)
    window.addEventListener('blur', reset)
    const unsubscribeGuestShortcut = window.api.ui.onToggleProjectsCollapse?.(() =>
      resolveProjectsToggle(shortcut.current)?.()
    )
    return () => {
      unsubscribeGuestShortcut?.()
      removeAppKeyListener('keydown', onKeyDown)
      removeAppKeyListener('keyup', readKeyUp)
      window.removeEventListener('blur', reset)
    }
  }, [enabled])
  return useCallback((toggle: Toggle | null) => {
    shortcut.current = toggle
    return () => {
      shortcut.current = undefined
    }
  }, [])
}
