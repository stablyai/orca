import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import React, { useCallback, useLayoutEffect, useRef } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { listHiddenByRailPage } from '@/components/app-rail/app-rail-navigation'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { PROJECTS_SECTION_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import {
  getPinnedWorktreeDisplayPolicy,
  type PinnedWorktreeDisplayPolicy
} from '../../../../../../shared/sidebar-list/row-types'
import type { LastActiveCycleWorkspace } from './worktree-keyboard-cycle'
import { getRenderedWorkspaceRowsInSidebarOrder } from './worktree-sidebar-row-preference'
import { readBotsKeyboardCycleEntries } from './bots-keyboard-cycle-entries'
import { stepSidebarWorkspace, type SidebarStepTarget } from './sidebar-shortcut-step'
import {
  isSidebarCycleOriginCurrent,
  sidebarPreviewCommitDelay,
  shouldDropSidebarKeyboardPreview,
  type SidebarCycleOrigin
} from './sidebar-section-keyboard-cycle'
import {
  readSidebarCycleOrigin,
  selectSidebarBotsShown,
  setSidebarKeyboardPreview,
  useSidebarCycleOrigin
} from './sidebar-keyboard-cycle-state'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import {
  computeUnmountedSidebarRows,
  registerWorktreeViewportKeyboardHandler
} from '../listing/visible-worktrees'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { focusActiveWorkspaceSurfaceFromSidebar, focusProjects } from './focus-workspace-surface'
import type { WorktreeContextMenuDeleteIntent } from '../../workspace-actions/context-menu/worktree-context-menu-delete-intent'
import { useSidebarWorkspaceDeleteKeyboard } from './use-sidebar-workspace-delete-keyboard'
import { textInputOwnsComposition } from '../../../../../../shared/keybindings/text-input-shortcut-policy'

export { withKeyboardPreview } from './worktree-keyboard-cycle'

export type KeyboardViewport = {
  rows: HostSectionRow[]
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
  scrollRef: React.RefObject<HTMLDivElement | null>
  markDirectScrollInput: () => void
  onKeyboardSelect?: (worktree: Worktree) => void
  focusedWorktree?: Worktree | null
  focusedWorkspaceExecutionHostId?: ExecutionHostId | null
  resolveDeleteIntent: () => WorktreeContextMenuDeleteIntent | null
}

export function useWorktreeListKeyboardNavigation(onPendingFocus?: () => void) {
  const viewportRef = useRef<KeyboardViewport | null>(null)
  const setViewport = useCallback((viewport: KeyboardViewport | null) => {
    viewportRef.current = viewport
  }, [])
  const keybindings = useAppStoreKey('keybindings')
  const from = useSidebarCycleOrigin()
  const lastActiveWorkspaceRef = useRef<LastActiveCycleWorkspace | null>(null)
  useLayoutEffect(() => {
    // Closing the last tab clears both selection and host; history retains only the id.
    if (from.worktreeId !== null) {
      lastActiveWorkspaceRef.current = {
        worktreeId: from.worktreeId,
        executionHostId: from.executionHostId
      }
    }
  }, [from])

  // Held arrows move only the sidebar highlight; the workspace under it switches once the repeat stops.
  // from: another input switching workspaces mid-hold invalidates the preview, so it never pulls the user back.
  // Shared with the Bots section, whose rows a held key previews the same way.
  const previewRef = useRef<{ target: SidebarStepTarget; from: SidebarCycleOrigin } | null>(null)
  const previewCommitTimerRef = useRef<number | null>(null)
  const lastRepeatAtRef = useRef<number | null>(null)
  const clearPreviewCommitTimer = useCallback(() => {
    window.clearTimeout(previewCommitTimerRef.current ?? undefined)
    previewCommitTimerRef.current = null
  }, [])
  const dropPreview = useCallback(() => {
    clearPreviewCommitTimer()
    lastRepeatAtRef.current = null
    if (previewRef.current !== null) {
      previewRef.current = null
      setSidebarKeyboardPreview(null)
    }
  }, [clearPreviewCommitTimer])
  const { handleDeleteKeyDown, handleContainerKeyUp, resetDeleteGesture } =
    useSidebarWorkspaceDeleteKeyboard({
      keybindings,
      resolveDeleteIntent: () => viewportRef.current?.resolveDeleteIntent() ?? null,
      dropPreview
    })
  const commitPreview = useCallback(() => {
    const preview = previewRef.current
    dropPreview()
    const state = useAppStore.getState()
    if (!preview || !isSidebarCycleOriginCurrent(preview.from, readSidebarCycleOrigin(state))) {
      return
    }
    // Catalog hydration or a fold can remove the previewed row before key release.
    const { row, worktreeId, executionHostId, botEntryKey } = preview.target
    const viewport = viewportRef.current
    const stillListed = row
      ? !(selectSidebarBotsShown(state) && state.collapsedGroups.has(PROJECTS_SECTION_GROUP_KEY)) &&
        getRenderedWorkspaceRowsInSidebarOrder(
          viewport?.rows ?? computeUnmountedSidebarRows(),
          viewport?.pinnedDisplayPolicy ?? getPinnedWorktreeDisplayPolicy(state.settings)
        ).some(
          (current) =>
            current.rowKey === row.rowKey &&
            current.worktree.id === worktreeId &&
            getWorktreeExecutionHostId(current.worktree, current.repo) === executionHostId
        )
      : readBotsKeyboardCycleEntries().some(
          (entry) =>
            entry.entryKey === botEntryKey &&
            entry.worktreeId === worktreeId &&
            entry.executionHostId === executionHostId
        )
    if (stillListed) {
      preview.target.activate()
    }
  }, [dropPreview])
  useLayoutEffect(() => dropPreview, [dropPreview])

  const navigateWorktree = useCallback(
    (direction: 'up' | 'down', isRepeat: boolean, selectInList = false) => {
      const { worktreeNavHistory, worktreeNavHistoryIndex, settings } = useAppStore.getState()
      const viewport = viewportRef.current
      const previewState = previewRef.current
      const preview =
        previewState && isSidebarCycleOriginCurrent(previewState.from, from)
          ? previewState.target
          : null
      const focused = selectInList ? viewport?.focusedWorktree : null
      // Cycle actual rendered rows so collapse, pins, hosts, folders and popped-out markers stay aligned with the screen.
      // The shortcut also crosses into the Bots section's rows; arrows in the focused list stay in it.
      const next = stepSidebarWorkspace({
        withBots: !selectInList,
        onFocusProjectWindow: dropPreview,
        rows: viewport?.rows ?? (onPendingFocus ? computeUnmountedSidebarRows() : []),
        pinnedDisplayPolicy:
          viewport?.pinnedDisplayPolicy ?? getPinnedWorktreeDisplayPolicy(settings),
        activeWorktreeId: preview?.worktreeId ?? focused?.id ?? from.worktreeId,
        activeWorkspaceExecutionHostId: preview
          ? preview.executionHostId
          : focused
            ? (viewport?.focusedWorkspaceExecutionHostId ?? null)
            : from.executionHostId,
        lastActiveWorkspace: lastActiveWorkspaceRef.current,
        navHistory: worktreeNavHistory,
        navHistoryIndex: worktreeNavHistoryIndex,
        direction
      })
      if (selectInList && next?.row) {
        viewport?.onKeyboardSelect?.(next.row.worktree)
      }
      if (shouldDropSidebarKeyboardPreview({ hasTarget: next !== null, isRepeat })) {
        dropPreview()
      }
      if (!next) {
        return
      }
      if (isRepeat) {
        previewRef.current = { target: next, from }
        const { worktreeId, executionHostId, botEntryKey } = next
        setSidebarKeyboardPreview({ worktreeId, executionHostId, botEntryKey, from })
        const now = performance.now()
        const delay = sidebarPreviewCommitDelay(lastRepeatAtRef.current, now)
        lastRepeatAtRef.current = now
        clearPreviewCommitTimer()
        previewCommitTimerRef.current = window.setTimeout(commitPreview, delay)
        next.reveal?.()
      } else {
        next.activate()
      }
    },
    [onPendingFocus, from, clearPreviewCommitTimer, commitPreview, dropPreview]
  )

  useLayoutEffect(() => {
    const endListNavigation = () => {
      viewportRef.current?.scrollRef.current?.removeAttribute('data-keyboard-navigation')
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      // Why the rail check: a rail page hides the list (still mounted); its shortcuts must not act on hidden rows.
      if (
        e.defaultPrevented ||
        e.isComposing ||
        useAppStore.getState().activeModal !== 'none' ||
        listHiddenByRailPage()
      ) {
        return
      }

      const platform = getShortcutPlatform()
      if (
        keybindingMatchesAction('sidebar.focusWorktreeList', e, platform, keybindings) &&
        !textFieldClaimsActionKey(e, 'sidebar.focusWorktreeList') &&
        !hasVisibleOverlay()
      ) {
        dropPreview()
        if (onPendingFocus) {
          onPendingFocus()
        } else {
          focusProjects(() => viewportRef.current?.scrollRef.current ?? null)
        }
        e.preventDefault()
        return
      }

      const direction = keybindingMatchesAction('worktree.navigateUp', e, platform, keybindings)
        ? 'up'
        : keybindingMatchesAction('worktree.navigateDown', e, platform, keybindings)
          ? 'down'
          : null
      const directionAction = direction === 'up' ? 'worktree.navigateUp' : 'worktree.navigateDown'
      if (direction && !textFieldClaimsActionKey(e, directionAction) && !hasVisibleOverlay()) {
        endListNavigation()
        viewportRef.current?.markDirectScrollInput()
        navigateWorktree(direction, e.repeat)
        e.preventDefault()
        // Why: a user-bound chord fired from a field must not also reach the field's own handler.
        e.stopPropagation()
      }
    }

    const handleKeyUp = () => {
      if (previewRef.current !== null) {
        commitPreview()
      }
    }
    // Why every press: a click on a row or agent row hands keys back to the workspace; modifier selection reclaims them on click.
    const cancelNavigation = () => {
      endListNavigation()
      resetDeleteGesture()
      dropPreview()
    }
    const handleFocusOut = (event: FocusEvent) => {
      if (event.target === viewportRef.current?.scrollRef.current) {
        endListNavigation()
        resetDeleteGesture()
      }
    }
    const unregisterViewportHandler = registerWorktreeViewportKeyboardHandler()
    addAppKeyListener('keydown', handleKeyDown)
    window.addEventListener('keyup', handleKeyUp, { capture: true })
    window.addEventListener('pointerdown', cancelNavigation, { capture: true })
    window.addEventListener('pointercancel', cancelNavigation, { capture: true })
    window.addEventListener('focusout', handleFocusOut, { capture: true })
    window.addEventListener('blur', cancelNavigation)
    return () => {
      unregisterViewportHandler()
      removeAppKeyListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', handleKeyUp, { capture: true })
      window.removeEventListener('pointerdown', cancelNavigation, { capture: true })
      window.removeEventListener('pointercancel', cancelNavigation, { capture: true })
      window.removeEventListener('focusout', handleFocusOut, { capture: true })
      window.removeEventListener('blur', cancelNavigation)
      resetDeleteGesture()
    }
  }, [
    commitPreview,
    dropPreview,
    keybindings,
    navigateWorktree,
    onPendingFocus,
    resetDeleteGesture
  ])

  const handleContainerKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (textInputOwnsComposition(e.nativeEvent)) {
        resetDeleteGesture()
        return
      }
      if (
        e.defaultPrevented ||
        e.target !== e.currentTarget ||
        useAppStore.getState().activeModal !== 'none' ||
        hasVisibleOverlay()
      ) {
        return
      }
      if (handleDeleteKeyDown(e)) {
        return
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        // The focused DOM node owns navigation, including while a new terminal mounts.
        e.currentTarget.setAttribute('data-keyboard-navigation', '')
        viewportRef.current?.markDirectScrollInput()
        navigateWorktree(e.key === 'ArrowUp' ? 'up' : 'down', e.repeat, true)
        e.preventDefault()
      } else if (e.key === 'Enter') {
        if (previewRef.current !== null) {
          commitPreview()
        }
        focusActiveWorkspaceSurfaceFromSidebar(e.currentTarget)
        e.preventDefault()
      } else if (['PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) {
        viewportRef.current?.markDirectScrollInput()
      }
    },
    [commitPreview, handleDeleteKeyDown, resetDeleteGesture, navigateWorktree]
  )

  return {
    handleContainerKeyDown,
    handleContainerKeyUp,
    handleContainerBlur: resetDeleteGesture,
    setViewport
  }
}
