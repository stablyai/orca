import type { AppState } from '@/store/types'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { revealHostInHostFilter } from '../../worktree-list/controls/host-filter-reveal'
import {
  revealRepoInProjectFilter,
  type ProjectFilterRevealState
} from '@/lib/workspace/sidebar-visibility/project-filter-reveal'

export type AddRepoSkipFinalizationState = ProjectFilterRevealState &
  Pick<
    AppState,
    'visibleWorkspaceHostIds' | 'workspaceHostScope' | 'setVisibleWorkspaceHostIds'
  > & {
    activeRepoId: string | null
    showActiveOnly: boolean
    setActiveRepo: (repoId: string | null) => void
    setShowActiveOnly: (value: boolean) => void
  }

export function finalizeImportedRepoAfterSkip(
  state: AddRepoSkipFinalizationState,
  importedRepoId: string
): void {
  // Skip avoids workspace creation/activation; it must still reveal the imported project through sidebar filters.
  if (state.activeRepoId !== importedRepoId) {
    state.setActiveRepo(importedRepoId)
  }
  revealRepoInProjectFilter(state, importedRepoId)
  const importedRepo = state.repos.find((repo) => repo.id === importedRepoId)
  if (importedRepo) {
    revealHostInHostFilter(state, getRepoExecutionHostId(importedRepo))
  }
  if (state.showActiveOnly) {
    state.setShowActiveOnly(false)
  }
}
