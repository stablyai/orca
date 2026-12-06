import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { handleSwitchTabAcrossAllTypes } from '@/lib/workspace/tabs/ipc-tab-switch'
import { replayAppKeyDown } from '@/lib/keyboard/app-keyboard-router'
import { resolveFloatingWorkspaceBrowserWorkspaceId } from '@/components/floating-terminal/workspace/floating-workspace-terminal-actions'
import {
  dispatchFloatingWorkspaceGuestClose,
  dispatchFloatingWorkspaceGuestSelectIndex
} from '@/components/floating-terminal/workspace/floating-workspace-guest-bridge'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'

import { useAppStore } from '../../../store/index'

const chatTranscriptSelector = '[data-native-chat-scroll]'
const tabSwipeSurfaceSelector = `[data-workspace-tab-bar], ${chatTranscriptSelector}`

function isInHorizontalScroller(target: Element, transcript: Element): boolean {
  for (let node: Element | null = target; node && node !== transcript; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth) {
      const { overflowX } = window.getComputedStyle(node)
      if (overflowX === 'auto' || overflowX === 'scroll') {
        return true
      }
    }
  }
  return false
}

export function registerTabLifecycleIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    // Why: a focused page is its own process, so main hands its tab chords back to run through
    // the same app shortcut owners a key pressed in Orca's own UI reaches.
    window.api.ui.onBrowserPageTabShortcut((input) =>
      replayAppKeyDown(
        Object.assign(
          new KeyboardEvent('keydown', {
            key: input.key,
            code: input.code,
            altKey: input.alt,
            metaKey: input.meta,
            ctrlKey: input.control,
            shiftKey: input.shift,
            cancelable: true
          }),
          // Why: keybinding matching reads this field, so a double-tap binding matches the replay too.
          { doubleTapModifier: input.doubleTapModifier }
        )
      )
    )
  )
  unsubs.push(
    window.api.ui.onCloseActiveTab((payload) => {
      dispatchWorkspaceTabCommand({
        type: 'close',
        ...(payload?.sourceId
          ? { target: { kind: 'browser-source', sourceId: payload.sourceId } as const }
          : {})
      })
    })
  )

  unsubs.push(
    window.api.ui.onCloseFloatingItem(({ sourceId }) => {
      // Resolve main’s page ID to its floating browser workspace, then use the mounted panel’s pin/reclaim-aware close; stale IDs no-op.
      const workspaceId = resolveFloatingWorkspaceBrowserWorkspaceId(
        useAppStore.getState(),
        sourceId
      )
      if (!workspaceId) {
        return
      }
      dispatchFloatingWorkspaceGuestClose({ sourceId: workspaceId })
    })
  )
  unsubs.push(
    window.api.ui.onSelectFloatingIndex(({ index }) => {
      dispatchFloatingWorkspaceGuestSelectIndex({ index })
    })
  )

  unsubs.push(
    window.api.ui.onSwitchRecentTab(() => {
      dispatchWorkspaceTabCommand({ type: 'previous-recent' })
    })
  )

  unsubs.push(
    window.api.ui.onTabStripSwipe((direction, x, y) => {
      const hoveredSurface = document.querySelector(`:is(${tabSwipeSurfaceSelector}):hover`)
      // Keep the leaf target even when hover is used to handle draggable tab strips.
      const target = hoveredSurface
        ? (Array.from(hoveredSurface.querySelectorAll(':hover')).at(-1) ?? hoveredSurface)
        : document.elementFromPoint(x, y)
      const surface = target?.closest(tabSwipeSurfaceSelector)
      if (!target || !surface) {
        return
      }
      const isTranscript = surface.matches(chatTranscriptSelector)
      if (isTranscript && isInHorizontalScroller(target, surface)) {
        return
      }

      const floatingPanelOwned = surface.closest('[data-floating-terminal-panel]') !== null
      const group = surface.closest<HTMLElement>(
        '[data-tab-group-strip-id], [data-tab-group-body-id]'
      )
      // Room, terminal-backed and structured chats share the retained pane host.
      const pane = surface.closest<HTMLElement>('[data-retained-pane-host]')
      const store = useAppStore.getState()
      const worktreeId = floatingPanelOwned ? FLOATING_TERMINAL_WORKTREE_ID : store.activeWorktreeId
      const ownerWorktreeId = group?.dataset.worktreeId ?? pane?.dataset.retainedPaneWorktreeId
      if (!worktreeId || (ownerWorktreeId !== undefined && ownerWorktreeId !== worktreeId)) {
        return
      }
      const groupId =
        group?.dataset.tabGroupStripId ??
        group?.dataset.tabGroupBodyId ??
        pane?.dataset.retainedPaneGroupId
      // Only the floating panel's shared title bar can switch without an owner group.
      if (!groupId && (!floatingPanelOwned || isTranscript)) {
        return
      }
      if (groupId && store.activeGroupIdByWorktree[worktreeId] !== groupId) {
        if (!store.groupsByWorktree[worktreeId]?.some((candidate) => candidate.id === groupId)) {
          return
        }
        store.focusGroup(worktreeId, groupId)
      }
      if (floatingPanelOwned) {
        dispatchWorkspaceTabCommand({
          type: 'switch',
          direction,
          scope: 'all-types',
          floatingPanelOwned: true
        })
      } else {
        handleSwitchTabAcrossAllTypes(direction)
      }
    })
  )
}
