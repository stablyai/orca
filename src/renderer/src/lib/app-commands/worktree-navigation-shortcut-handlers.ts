// Split from app-command-handlers.ts to keep it under the max-lines limit.
import type { KeybindingActionId } from '../../../../shared/keybindings/types'
import { canNavigateWorktreeHistory } from '../../app-shell/chrome/titlebar-worktree-history-controls'
import { recentWorkspaceShortcut } from '@/lib/workspace/activation/switch-to-recent-workspace'
import { useAppStore } from '../../store/index'

type AppStoreState = ReturnType<typeof useAppStore.getState>

export function worktreeNavigationShortcutHandlers(
  activeView: AppStoreState['activeView'],
  creationLayoutActive: boolean,
  claim: (actionId: KeybindingActionId, run: () => void) => boolean
): [KeybindingActionId, () => boolean][] {
  return [
    [
      'worktree.history.back',
      () => {
        const { activeModal } = useAppStore.getState()
        if (creationLayoutActive || !canNavigateWorktreeHistory({ activeView, activeModal })) {
          return false
        }
        return claim('worktree.history.back', () => useAppStore.getState().goBackWorktree())
      }
    ],
    [
      'worktree.history.forward',
      () => {
        const { activeModal } = useAppStore.getState()
        if (creationLayoutActive || !canNavigateWorktreeHistory({ activeView, activeModal })) {
          return false
        }
        return claim('worktree.history.forward', () => useAppStore.getState().goForwardWorktree())
      }
    ],
    ['worktree.switchRecent', recentWorkspaceShortcut(creationLayoutActive, claim)]
  ]
}
