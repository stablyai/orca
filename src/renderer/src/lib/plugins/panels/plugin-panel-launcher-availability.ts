import { pluginCommandUnavailableReason } from '@/components/plugins/page/plugin-contribution-action-availability'
import type { Translate } from '@/i18n/use-translate'
import { canRevealRightSidebar } from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import type { AppState } from '@/store/types'

export function canRevealPluginPanel(
  state: Pick<
    AppState,
    | 'activeView'
    | 'previousViewBeforeSettings'
    | 'activePendingCreationId'
    | 'pendingWorktreeCreations'
  >
): boolean {
  const activeView =
    state.activeView === 'settings' ? state.previousViewBeforeSettings : state.activeView
  return canRevealRightSidebar({
    activeView,
    creationLayoutActive: selectWorktreeCreationSurfaceShown({
      activeView,
      activePendingCreationId: state.activePendingCreationId,
      pendingWorktreeCreations: state.pendingWorktreeCreations
    })
  })
}

/** Why a control that shows a panel cannot act now, or null when it can: a tab opens in a
 *  workspace and the sidebar paints over one, so with none open there is nowhere to show it. */
export function pluginPanelLauncherUnavailableReason(
  panel: unknown,
  activeWorktreeId: string | null,
  t?: Translate
): string | null {
  // Why the command's wording: it is the same condition, and people already read it there.
  return panel
    ? pluginCommandUnavailableReason({ context: 'workspace' }, activeWorktreeId, t)
    : null
}
