import { useAppStateValue } from '../retained-views/app-state-view'
import { getProjectHostSetupProjectionFromState } from './project-host-setup-selector'

export const useProjectHostSetupProjection = () =>
  useAppStateValue((s) => getProjectHostSetupProjectionFromState(s))
