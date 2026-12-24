import type { UISlice } from './ui-slice-contract'
import type { AppStoreSet } from '../../types'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../../shared/workspace-view/workspace-row-filters'

/** The sidebar's Hide by status filter: off by default, hiding Done once turned on. */
export function createWorkspaceStatusFilterActions(
  set: AppStoreSet
): Pick<
  UISlice,
  | 'hideWorkspacesByStatus'
  | 'setHideWorkspacesByStatus'
  | 'hiddenWorkspaceStatusIds'
  | 'setHiddenWorkspaceStatusIds'
> {
  return {
    hideWorkspacesByStatus: false,
    setHideWorkspacesByStatus: (v) => set({ hideWorkspacesByStatus: v }),
    hiddenWorkspaceStatusIds: NO_WORKSPACE_ROW_FILTERS.hiddenWorkspaceStatusIds,
    setHiddenWorkspaceStatusIds: (ids) => set({ hiddenWorkspaceStatusIds: ids })
  }
}
