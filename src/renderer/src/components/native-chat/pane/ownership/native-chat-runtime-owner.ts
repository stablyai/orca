import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { createNativeChatTabOwnerSelector } from '@/lib/agent-session/tab-identity/native-chat-tab-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { AppState } from '@/store/types'

export type NativeChatRuntimeOwnerState = Pick<AppState, 'tabsByWorktree'> &
  WorktreeRuntimeOwnerState

export function createNativeChatRuntimeSelector(terminalTabId: string) {
  const selectOwner = createNativeChatTabOwnerSelector(terminalTabId)
  return (state: NativeChatRuntimeOwnerState): string | null => {
    return runtimeEnvironmentIdOrLocalUnlessTwin(
      state,
      selectOwner({ tabsByWorktree: state.tabsByWorktree })
    )
  }
}
