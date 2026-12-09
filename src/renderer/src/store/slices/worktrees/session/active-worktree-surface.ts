import type { AppState } from '../../../types'
import type { WorkspaceVisibleTabType } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { ActiveSurfaceSourceState } from '../../tabs/tabs-surface'
import { deriveActiveSurfaceForWorktree } from '../../tabs/tabs-surface'
import { hiddenFloatingPanelEntityIds } from '../../tabs/floating-panel-hidden-selection'

export function resolveActivatedWorktreeSurface(
  s: ActiveSurfaceSourceState &
    Pick<AppState, 'rightSidebarExplorerViewByWorktree' | 'worktreeFloatingPanelOpenByWorktree'>,
  worktreeId: string,
  preferredActiveUnifiedTabId: string | undefined,
  reconciledActiveTabId: string | null
): {
  restoredRightSidebarExplorerView: NonNullable<
    AppState['rightSidebarExplorerViewByWorktree']
  >[string]
  activeFileId: string | null
  activeBrowserTabId: string | null
  activeTabType: WorkspaceVisibleTabType
  activeTabId: string | null
} {
  return {
    restoredRightSidebarExplorerView: s.rightSidebarExplorerViewByWorktree?.[worktreeId] ?? 'files',
    ...deriveActiveSurfaceForWorktree(s, worktreeId, undefined, {
      legacySelection: 'remembered-type',
      preferredTabId: preferredActiveUnifiedTabId ?? reconciledActiveTabId ?? undefined,
      // A hidden panel's terminal would otherwise come back as the workspace's foreground tab.
      ignoredEntityIds: hiddenFloatingPanelEntityIds(s, worktreeId)
    })
  }
}
