import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceLineage } from '../../../../shared/worktree/lineage-types'
import { preserveFolderLineageUncertainty } from '../../../../shared/worktree/lineage/lineage-uncertainty'
import {
  deleteLineageRecordKey,
  setLineageRecordKey
} from '../../../../shared/worktree/lineage/lineage-record-census'

// Store-side name for the counted lineage record writes (see lineage-record-census).
export { deleteLineageRecordKey, setLineageRecordKey }

/** Saves a workspace-row parent in place of the child's row or cross-store link, first keeping any
 *  folder-edge uncertainty the replaced link held. */
export function saveWorkspaceRow(state: PersistedState, lineage: WorkspaceLineage): void {
  preserveFolderLineageUncertainty(state, lineage.childWorkspaceKey)
  setLineageRecordKey(state.workspaceLineageByChildKey, lineage.childWorkspaceKey, lineage)
  deleteLineageRecordKey(state.crossStoreLineageByChildKey, lineage.childWorkspaceKey)
}
