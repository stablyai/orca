import type { KeybindingActionId } from '../../../../shared/keybindings/types'
import { appStoreActions } from '../../store/actions'
import { useAppStore } from '../../store/index'

type Claim = (actionId: KeybindingActionId, run: () => void) => boolean

/** Entry for the app command map: acts on the visible workspace's split, never on a lone group. */
export function tabGroupMaximizeCommandEntry(
  state: { activeWorktreeId: string | null; workspaceChromeActive: boolean },
  floatingWorkspaceFocused: boolean,
  claim: Claim
): [KeybindingActionId, () => boolean] {
  return [
    'tabGroup.toggleMaximize',
    () => {
      if (!state.workspaceChromeActive || floatingWorkspaceFocused || !state.activeWorktreeId) {
        return false
      }
      const worktreeId = state.activeWorktreeId
      if (useAppStore.getState().layoutByWorktree[worktreeId]?.type !== 'split') {
        return false
      }
      return claim('tabGroup.toggleMaximize', () =>
        appStoreActions.toggleTabGroupMaximize(worktreeId)
      )
    }
  ]
}
