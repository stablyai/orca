import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useAppStore } from '@/store/index'
import type { KeybindingActionId } from '../../../../shared/keybindings/types'

/** Claims the shortcut only when the active workspace has a saved link. */
export function claimOpenWorkspaceUrl(
  claim: (actionId: KeybindingActionId, run: () => void) => boolean
): boolean {
  const state = useAppStore.getState()
  const worktreeId = state.activeWorktreeId
  const url = worktreeId
    ? state.getKnownWorktreeById(worktreeId, state.activeWorkspaceExecutionHostId ?? undefined)
        ?.workspaceUrl
    : undefined
  return url
    ? claim('workspace.openUrl', () => openAppHttpLink(url, { worktreeId, destination: 'orca' }))
    : false
}
