import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { listHiddenByRailPage } from '@/components/app-rail/app-rail-navigation'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { onTabNumberShortcutActivated } from '@/lib/keyboard/tab-number-shortcuts'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import type {
  KeybindingActionId,
  KeybindingInput
} from '../../../../../../shared/keybindings/types'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import {
  getPinnedWorktreeDisplayPolicy,
  type PinnedWorktreeDisplayPolicy
} from '../../../../../../shared/sidebar-list/row-types'
import type { LastActiveCycleWorkspace } from './worktree-keyboard-cycle'
import { getRenderedWorkspaceRowsInSidebarOrder } from './worktree-sidebar-row-preference'
import { readBotsKeyboardCycleEntries } from './bots-keyboard-cycle-entries'
import { readStandaloneChatsKeyboardCycleEntries } from './standalone-chats-keyboard-cycle-entries'
import { stepSidebarWorkspace, type SidebarStepTarget } from './sidebar-shortcut-step'
import {
  isPendingSidebarPreviewOriginCurrent,
  sidebarPreviewCommitDelay,
  shouldDropSidebarKeyboardPreview,
  type PendingSidebarPreviewOrigin
} from './sidebar-section-keyboard-cycle'
import {
  readPendingSidebarPreviewOrigin,
  selectSidebarProjectsShown,
  setSidebarKeyboardPreview,
  useSidebarCycleOrigin
} from './sidebar-keyboard-cycle-state'
import {
  createKeyboardDoubleTapReader,
  listenForAppShortcuts
} from '@/hooks/app-commands/keyboard-double-tap-reader'
import {
  computeUnmountedSidebarRows,
  registerWorktreeViewportKeyboardHandler
} from '../listing/visible-worktrees'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  runWorktreeContextMenuDeleteIntent,
  type WorktreeContextMenuDeleteIntent
} from '../../workspace-actions/context-menu/worktree-context-menu-delete-intent'
import { focusProjects } from './focus-workspace-surface'

export { withKeyboardPreview } from './worktree-keyboard-cycle'

export function readWorktreeListShortcut(
  e: KeyboardEvent,
  input: KeybindingInput,
  focusOnly = false
): 'focus' | 'up' | 'down' | undefined {
  const { activeModal, keybindings } = useAppStore.getState()
  // Why the rail check: a rail page hides the list (still mounted); its shortcuts must not act on hidden rows.
  if (
    e.defaultPrevented ||
    e.isComposing ||
    activeModal !== 'none' ||
    listHiddenByRailPage() ||
    (e.target instanceof Element && e.target.closest('[data-shortcut-recorder-active]'))
  ) {
    return
  }

  const platform = getShortcutPlatform()
  const matches = (action: KeybindingActionId) =>
    keybindingMatchesAction(action, input, platform, keybindings) &&
    !textFieldClaimsActionKey(e, action) &&
    !hasVisibleOverlay()
  if (matches('sidebar.focusWorktreeList')) {
    return 'focus'
  }
  if (focusOnly) {
    return
  }
  return matches('worktree.navigateUp')
    ? 'up'
    : matches('worktree.navigateDown')
      ? 'down'
      : undefined
}

export type KeyboardViewport = {
  rows: HostSectionRow[]
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
  scrollRef: RefObject<HTMLDivElement | null>
  markDirectScrollInput: () => void
  onKeyboardSelect?: (worktree: Worktree) => void
  focusedWorktree?: Worktree | null
  focusedWorkspaceExecutionHostId?: ExecutionHostId | null
  resetDeleteGesture: () => void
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
  const previewRef = useRef<{
    target: SidebarStepTarget
    from: PendingSidebarPreviewOrigin
  } | null>(null)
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
  const commitPreview = useCallback(() => {
    const preview = previewRef.current
    if (!preview) {
      return
    }
    dropPreview()
    const state = useAppStore.getState()
    if (
      !isPendingSidebarPreviewOriginCurrent(preview.from, readPendingSidebarPreviewOrigin(state))
    ) {
      return
    }
    // Catalog hydration or a fold can remove the previewed row before key release.
    const { row, worktreeId, executionHostId, botEntryKey, standaloneChatEntryKey } = preview.target
    const viewport = viewportRef.current
    const stillListed = row
      ? selectSidebarProjectsShown(state) &&
        getRenderedWorkspaceRowsInSidebarOrder(
          viewport?.rows ?? computeUnmountedSidebarRows(),
          viewport?.pinnedDisplayPolicy ?? getPinnedWorktreeDisplayPolicy(state.settings)
        ).some(
          (current) =>
            current.rowKey === row.rowKey &&
            current.worktree.id === worktreeId &&
            getWorktreeExecutionHostId(current.worktree, current.repo) === executionHostId
        )
      : standaloneChatEntryKey
        ? readStandaloneChatsKeyboardCycleEntries().some(
            (entry) =>
              entry.entryKey === standaloneChatEntryKey &&
              entry.worktreeId === worktreeId &&
              entry.executionHostId === executionHostId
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
      const state = useAppStore.getState()
      const { worktreeNavHistory, worktreeNavHistoryIndex, settings } = state
      const currentOrigin = readPendingSidebarPreviewOrigin(state, from)
      const viewport = viewportRef.current
      const previewState = previewRef.current
      const preview =
        previewState && isPendingSidebarPreviewOriginCurrent(previewState.from, currentOrigin)
          ? previewState.target
          : null
      const focused = selectInList ? viewport?.focusedWorktree : null
      // Cycle actual rendered rows so collapse, pins, hosts, folders and popped-out markers stay aligned with the screen.
      // The shortcut also crosses into the Bots section's rows; arrows in the focused list stay in it.
      const next = stepSidebarWorkspace({
        withBots: !selectInList,
        activeStandaloneChatKey: preview?.standaloneChatEntryKey ?? null,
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
        previewRef.current = { target: next, from: currentOrigin }
        const { worktreeId, executionHostId, botEntryKey, standaloneChatEntryKey } = next
        setSidebarKeyboardPreview({
          worktreeId,
          executionHostId,
          botEntryKey,
          standaloneChatEntryKey,
          from
        })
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

  // The listener effect re-runs when the workspace changes, which must not drop a half-finished double tap.
  const [doubleTapReader] = useState(createKeyboardDoubleTapReader)
  useLayoutEffect(() => {
    const endListNavigation = () => {
      viewportRef.current?.scrollRef.current?.removeAttribute('data-keyboard-navigation')
    }
    const handleKeyDown = (e: KeyboardEvent, input: KeybindingInput) => {
      const shortcut = readWorktreeListShortcut(e, input)
      if (shortcut === 'focus') {
        dropPreview()
        if (onPendingFocus) {
          onPendingFocus()
        } else {
          focusProjects(() => viewportRef.current?.scrollRef.current ?? null)
        }
        e.preventDefault()
        return
      }

      if (shortcut) {
        endListNavigation()
        viewportRef.current?.markDirectScrollInput()
        navigateWorktree(shortcut, e.repeat)
        e.preventDefault()
        // Why: a user-bound chord fired from a field must not also reach the field's own handler.
        e.stopPropagation()
      }
    }

    // Why every press: a click on a row or agent row hands keys back to the workspace; modifier selection reclaims them on click.
    const cancelNavigation = () => {
      endListNavigation()
      viewportRef.current?.resetDeleteGesture()
      dropPreview()
    }
    const handleFocusOut = (event: FocusEvent) => {
      if (event.target === viewportRef.current?.scrollRef.current) {
        endListNavigation()
        viewportRef.current?.resetDeleteGesture()
      }
    }
    const unregisterViewportHandler = registerWorktreeViewportKeyboardHandler()
    const stopTabNumberInvalidation = onTabNumberShortcutActivated(dropPreview)
    const stopListening = listenForAppShortcuts(handleKeyDown, { reader: doubleTapReader })
    const controller = new AbortController()
    const capture = { signal: controller.signal, capture: true }
    window.addEventListener('keyup', commitPreview, capture)
    window.addEventListener('pointerdown', cancelNavigation, capture)
    window.addEventListener('pointercancel', cancelNavigation, capture)
    window.addEventListener('focusout', handleFocusOut, capture)
    window.addEventListener('blur', cancelNavigation, { signal: controller.signal })
    return () => {
      unregisterViewportHandler()
      stopTabNumberInvalidation()
      stopListening()
      controller.abort()
      viewportRef.current?.resetDeleteGesture()
    }
  }, [commitPreview, doubleTapReader, dropPreview, navigateWorktree, onPendingFocus])

  const deleteSelection = useCallback(
    (intent: WorktreeContextMenuDeleteIntent) => {
      dropPreview()
      runWorktreeContextMenuDeleteIntent(intent)
    },
    [dropPreview]
  )
  return { keybindings, setViewport, deleteSelection, commitPreview, navigateWorktree }
}
