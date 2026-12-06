import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { handleSwitchTabAcrossAllTypes } from '@/lib/workspace/tabs/ipc-tab-switch'
import { replayAppKeyDown } from '@/lib/keyboard/app-keyboard-router'
import { resolveFloatingWorkspaceBrowserWorkspaceId } from '@/components/floating-terminal/workspace/floating-workspace-terminal-actions'
import {
  dispatchFloatingWorkspaceGuestClose,
  dispatchFloatingWorkspaceGuestSelectIndex
} from '@/components/floating-terminal/workspace/floating-workspace-guest-bridge'

import { useAppStore } from '../../../store/index'

const tabSwipeSurfaceSelector = '[data-workspace-tab-bar], [data-native-chat-scroll]'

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
      const surface =
        document.querySelector(`:is(${tabSwipeSurfaceSelector}):hover`) ??
        document.elementFromPoint(x, y)?.closest(tabSwipeSurfaceSelector)
      if (!surface) {
        return
      }
      if (surface.closest('[data-floating-terminal-panel]')) {
        dispatchWorkspaceTabCommand({
          type: 'switch',
          direction,
          scope: 'all-types',
          floatingPanelOwned: true
        })
        return
      }
      const group = surface.closest<HTMLElement>(
        '[data-tab-group-strip-id], [data-tab-group-body-id]'
      )
      const store = useAppStore.getState()
      const worktreeId = group?.dataset.worktreeId ?? store.activeWorktreeId
      if (!worktreeId || store.activeWorktreeId !== worktreeId) {
        return
      }
      // Structured chat overlays render outside the tab group's DOM subtree.
      const chatTabId = surface.closest<HTMLElement>(
        '[data-structured-agent-session-overlay-tab-id]'
      )?.dataset.structuredAgentSessionOverlayTabId
      const groupId =
        group?.dataset.tabGroupStripId ??
        group?.dataset.tabGroupBodyId ??
        store.unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.id === chatTabId)?.groupId
      if (!groupId) {
        return
      }
      if (store.activeGroupIdByWorktree[worktreeId] !== groupId) {
        store.focusGroup(worktreeId, groupId)
      }
      handleSwitchTabAcrossAllTypes(direction)
    })
  )
}
