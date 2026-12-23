import type { AppState } from '@/store/types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  indexHiddenProjects,
  withoutHiddenFilterRepoIds
} from '../../../../../../shared/project/catalog/hidden-projects'

export type ProjectFilterRevealState = Pick<
  AppState,
  'filterRepoIds' | 'setFilterRepoIds' | 'repos'
>

export function revealRepoInProjectFilter(state: ProjectFilterRevealState, repoId: string): void {
  if (state.filterRepoIds.length === 0 || state.filterRepoIds.includes(repoId)) {
    return
  }
  // Why: a filter that selects nothing listed is ignored, so adding one id would narrow the unfiltered view.
  const hidden = indexHiddenProjects(state.repos, LOCAL_EXECUTION_HOST_ID)
  if (withoutHiddenFilterRepoIds(state.filterRepoIds, hidden).length === 0) {
    return
  }
  state.setFilterRepoIds([...state.filterRepoIds, repoId])
}
