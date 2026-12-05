import { useAppStore } from '@/store'
import type { KeybindingActionId } from '../../../../shared/keybindings/types'

export function createEditorNavigationCommandHandlers({
  activeView,
  activeWorktreeId,
  claim
}: {
  activeView: string
  activeWorktreeId: string | null
  claim: (actionId: KeybindingActionId, run: () => void) => boolean
}): [KeybindingActionId, () => boolean][] {
  const available = activeView === 'terminal' && activeWorktreeId !== null
  return [
    [
      'editor.goBack',
      () =>
        available ? claim('editor.goBack', () => useAppStore.getState().goBackEditor()) : false
    ],
    [
      'editor.goForward',
      () =>
        available
          ? claim('editor.goForward', () => useAppStore.getState().goForwardEditor())
          : false
    ]
  ]
}
