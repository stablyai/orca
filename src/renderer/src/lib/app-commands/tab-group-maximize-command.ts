import type { KeybindingActionId } from '../../../../shared/keybindings/types'
import { useAppStore } from '../../store/index'

type Claim = (actionId: KeybindingActionId, run: () => void) => boolean

/** Entry for the app command map: the chord acts on the visible workspace's split, never on a lone group. */
export function tabGroupMaximizeCommandEntry(
  activeWorktreeId: string | null,
  workspaceChromeActive: boolean,
  floatingWorkspaceFocused: boolean,
  claim: Claim
): [KeybindingActionId, () => boolean] {
  return [
    'tabGroup.toggleMaximize',
    () => {
      if (!workspaceChromeActive || floatingWorkspaceFocused || !activeWorktreeId) {
        return false
      }
      const store = useAppStore.getState()
      if (store.layoutByWorktree[activeWorktreeId]?.type !== 'split') {
        return false
      }
      return claim('tabGroup.toggleMaximize', () => store.toggleTabGroupMaximize(activeWorktreeId))
    }
  ]
}
