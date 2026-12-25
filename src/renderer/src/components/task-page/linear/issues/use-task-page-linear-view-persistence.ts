import { useEffect } from 'react'
import { appStoreActions } from '@/store/actions'
import { serializeLinearIssueViewResumeState } from '../../../../../../shared/linear/issue-view-resume-state'
import type { TaskPageGroups } from '../../task-page-groups'
import { saveLinearIssueView } from '../filters/linear-issue-view-storage'

/** Saves the Linear search and view choices, skipping the first pass that only restored them. */
export function useTaskPageLinearViewPersistence(
  groups: Pick<
    TaskPageGroups,
    'resumeState' | 'linearIssueList' | 'linearFilterState' | 'linearView'
  >
) {
  const { linearSearchPersistReadyRef, linearViewPersistReadyRef, taskResumeApplied } =
    groups.resumeState
  const { appliedLinearSearch } = groups.linearIssueList
  const { linearIssueFiltersByWorkspaceId } = groups.linearFilterState
  const {
    linearViewMode,
    linearGroupBy,
    linearOrderBy,
    linearDisplayProperties,
    linearTeamPropertyTouched
  } = groups.linearView
  const { setTaskResumeState } = appStoreActions
  useEffect(() => {
    if (!taskResumeApplied) {
      return
    }
    if (!linearSearchPersistReadyRef.current) {
      linearSearchPersistReadyRef.current = true
      return
    }
    setTaskResumeState({
      linearQuery: appliedLinearSearch.trim()
    })
  }, [appliedLinearSearch, setTaskResumeState, taskResumeApplied, linearSearchPersistReadyRef])
  useEffect(() => {
    if (!taskResumeApplied) {
      return
    }
    if (!linearViewPersistReadyRef.current) {
      linearViewPersistReadyRef.current = true
      return
    }
    saveLinearIssueView(
      serializeLinearIssueViewResumeState({
        viewMode: linearViewMode,
        groupBy: linearGroupBy,
        orderBy: linearOrderBy,
        displayProperties: linearDisplayProperties,
        teamPropertyTouched: linearTeamPropertyTouched,
        filtersByWorkspaceId: linearIssueFiltersByWorkspaceId
      })
    )
  }, [
    linearDisplayProperties,
    linearGroupBy,
    linearIssueFiltersByWorkspaceId,
    linearOrderBy,
    linearTeamPropertyTouched,
    linearViewMode,
    taskResumeApplied,
    linearViewPersistReadyRef
  ])
}
