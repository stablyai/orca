import { useTaskPageLinearListEffects } from './issues/use-task-page-linear-list-effects'
import { useTaskPageLinearInOrcaEffects } from './issues/use-task-page-linear-in-orca-effects'
import { useTaskPageLinearCollectionEffects } from './projects/use-task-page-linear-collection-effects'
import { useTaskPageLinearCustomViewEffects } from './views/use-task-page-linear-custom-view-effects'
import type { TaskPageGroups } from '../task-page-groups'

/** Loads and saves the Linear lists; the order of the calls is the order their effects run. */
export function useTaskPageLinearEffects(
  groups: Pick<
    TaskPageGroups,
    | 'providerStatus'
    | 'accountScope'
    | 'sourceState'
    | 'sourceHosts'
    | 'resumeState'
    | 'linearDetail'
    | 'linearAttachments'
    | 'linearIssueList'
    | 'linearFilterState'
    | 'linearProjectList'
    | 'linearView'
    | 'linearProject'
    | 'linearRequests'
    | 'linearCustomViews'
    | 'linearListPage'
    | 'linearTeams'
    | 'linearTeamPicker'
  >
) {
  useTaskPageLinearListEffects(groups)
  useTaskPageLinearInOrcaEffects(groups)
  useTaskPageLinearCollectionEffects(groups)
  useTaskPageLinearCustomViewEffects(groups)
}
