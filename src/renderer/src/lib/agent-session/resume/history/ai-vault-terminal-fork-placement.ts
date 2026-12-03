import { useAppStore } from '@/store/index'
import type { TabSplitDirection } from '@/store/slices/tabs/tabs-slice-contract'

/** Where a forked CLI session opens: its own tab, or a split beside an already open pane. */
export type AiVaultTerminalForkPlacement = 'new-tab' | 'split-right' | 'split-down'

export const AI_VAULT_TERMINAL_FORK_PLACEMENTS: readonly AiVaultTerminalForkPlacement[] = [
  'new-tab',
  'split-right',
  'split-down'
]

export type AiVaultForkSplitTarget = {
  targetGroupId: string
  splitDirection: TabSplitDirection
}

/** Null opens the fork as its own tab; a split needs a group to split, so a workspace with no open
 *  group falls back to a new tab rather than refusing the resume. */
export function aiVaultForkSplitTarget(
  worktreeId: string,
  placement: AiVaultTerminalForkPlacement,
  groupId?: string | null
): AiVaultForkSplitTarget | null {
  if (placement === 'new-tab') {
    return null
  }
  const targetGroupId = groupId ?? useAppStore.getState().activeGroupIdByWorktree[worktreeId]
  if (!targetGroupId) {
    return null
  }
  return {
    targetGroupId,
    splitDirection: placement === 'split-right' ? 'right' : 'down'
  }
}
