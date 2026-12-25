import type { AppState } from '@/store/types'
import type { SmartSortSources } from '../../../../../../shared/sidebar-list/sorting/smart-sort'

/** The live window state a project-list Smart sort reads. */
export function windowSmartSortSources(state: AppState): SmartSortSources {
  return {
    tabsByWorktree: state.tabsByWorktree,
    agentStatusByPaneKey: state.agentStatusByPaneKey,
    runtimePaneTitlesByTabId: state.runtimePaneTitlesByTabId,
    ptyIdsByTabId: state.ptyIdsByTabId,
    migrationUnsupportedByPtyId: state.migrationUnsupportedByPtyId,
    terminalLayoutsByTabId: state.terminalLayoutsByTabId,
    attentionForWorktree: (worktree, now) =>
      state.agentStatusByPaneKey.projection.attention(worktree.id, worktree.lastActivityAt, now),
    hasFreshAttributedStatus: () => state.agentStatusByPaneKey.projection.hasFreshEvidence()
  }
}
