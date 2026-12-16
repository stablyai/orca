import type { WorktreeWithLineage } from '@/store/slices/worktrees/listing/worktree-slice-types'
import type { AppState } from '@/store/types'
import { parseOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import {
  lineageInstanceIdOfRow,
  workspaceKeyOfRow
} from '../../../../../shared/worktree/lineage/lineage-row-identity'

/** A workspace records the task that created it even after its dispatch history expires. */
export function dashboardWorkerOrigin(
  state: Partial<Pick<AppState, 'workspaceLineageByChildKey'>>,
  worktree: WorktreeWithLineage
): { creator: string; taskId: string; runId: string } | undefined {
  const key = workspaceKeyOfRow(worktree)
  const edge =
    worktree.workspaceLineage === undefined
      ? state.workspaceLineageByChildKey?.[key]
      : worktree.workspaceLineage
  if (
    edge?.origin !== 'orchestration' ||
    edge.childWorkspaceKey !== key ||
    !edge.childInstanceId ||
    edge.childInstanceId !== lineageInstanceIdOfRow(worktree) ||
    !edge.taskId ||
    !edge.orchestrationRunId ||
    worktree.botOwner?.released
  ) {
    return
  }
  const creator = parseOrcaSessionAddress(edge.createdByTerminalHandle)
  return creator ? { creator, taskId: edge.taskId, runId: edge.orchestrationRunId } : undefined
}
