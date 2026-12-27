import { resolveBrowserWorkspaceOwner } from '@/lib/browser/workspace/browser-workspace-source-resolution'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { replayAppKeyDown } from '@/lib/keyboard/app-keyboard-router'
import { activateTabNumberShortcut } from '@/lib/keyboard/tab-number-shortcuts'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { runClaimedPluginCommandMissingHere } from '@/lib/plugins/commands/plugin-command-execution'

export function switchRecentTabFromShortcut(): void {
  if (isModalBackdropShown()) {
    return
  }
  dispatchWorkspaceTabCommand({ type: 'previous-recent' })
}

function isCurrentWorkspaceSource(browserPageId: string, worktreeId: string): boolean {
  const state = useAppStore.getState()
  if (
    state.activeWorktreeId !== worktreeId ||
    !resolveBrowserWorkspaceOwner(state, browserPageId, worktreeId)
  ) {
    return false
  }
  return getResolvedExecutionHostIdForWorktree(state, worktreeId) !== null
}

export function registerTabLifecycleIpcBridge(unsubs: (() => void)[]): void {
  // Main knows the page and worktree but not its host. Only trust the selected copy if
  // selection has been stable since dispatch. A same-millisecond switch is ambiguous.
  let selectionChangedAt = 0
  unsubs.push(
    subscribeAppStoreKeys(['activeWorktreeId', 'activeWorkspaceExecutionHostId'], () => {
      selectionChangedAt = Date.now()
    }),
    // Why: main hands back keys it took (a focused page's tab chords, chords a plugin claims) to run
    // through the same app shortcut owners a key pressed in Orca's own UI reaches.
    window.api.ui.onBrowserPageTabShortcut((input) => {
      if (input.pluginCommand && runClaimedPluginCommandMissingHere(input.pluginCommand)) {
        return
      }
      const source = input.workspaceSource
      // Unscoped or stale replays can still belong to a tab or plugin on the same chord.
      const workspaceReplayBlocked =
        !source ||
        source.sentAt <= selectionChangedAt ||
        !isCurrentWorkspaceSource(source.browserPageId, source.worktreeId)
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
          { doubleTapModifier: input.doubleTapModifier, workspaceReplayBlocked }
        )
      )
    })
  )
  unsubs.push(
    window.api.ui.onCloseActiveTab((payload) => {
      // Why: main already consumed the guest's key, so drop it while a modal covers the tabs.
      if (isModalBackdropShown()) {
        return
      }
      dispatchWorkspaceTabCommand({
        type: 'close',
        ...(payload?.sourceId
          ? { target: { kind: 'browser-source', sourceId: payload.sourceId } as const }
          : {})
      })
    })
  )

  unsubs.push(
    window.api.ui.onSelectFloatingIndex(({ index }) => {
      activateTabNumberShortcut(index, FLOATING_TERMINAL_WORKTREE_ID)
    })
  )

  unsubs.push(window.api.ui.onSwitchRecentTab(switchRecentTabFromShortcut))
}
