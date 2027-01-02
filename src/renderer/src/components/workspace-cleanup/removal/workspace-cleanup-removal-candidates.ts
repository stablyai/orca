import type { WorkspaceCleanupCandidate } from '#shared/workspace-cleanup/workspace-cleanup'
import type { WorkspaceCleanupFailure } from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import type { WorktreeDeleteState } from '@/store/slices/worktrees/teardown/worktree-delete-state-types'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import {
  getWorkspaceCleanupCandidateHostId,
  resolveWorkspaceCleanupRemovalHostId
} from '#shared/workspace-cleanup/workspace-cleanup-host-identity'
import type { CloudVmDeleteTarget } from '../../sidebar/workspace-actions/deletion/cloud-vm-loss'
import type { WorkspaceCleanupAgentStopRequest } from './agent-consent/use-workspace-cleanup-agent-stop-gate'
import type { WorkspaceCleanupRemovalProgress } from './settlement/workspace-cleanup-background-removal'

export type WorkspaceCleanupRemovalController = {
  confirming: boolean
  confirmCandidates: WorkspaceCleanupCandidate[]
  removalProgress: WorkspaceCleanupRemovalProgress | null
  removalInFlight: boolean
  deletionPhaseByIdentity: Record<string, 'queued' | 'deleting'>
  /** Synchronous guard; state alone lags a second confirm click. */
  removalInFlightRef: { current: boolean }
  /** Keyed by host-qualified identity so a failure marks only the confirmed host's row. */
  rowFailures: Record<string, WorkspaceCleanupFailure>
  resetRowFailures: () => void
  resetForReopen: () => void
  openConfirmRemove: (candidates: readonly WorkspaceCleanupCandidate[]) => void
  confirmRemove: (candidates?: readonly WorkspaceCleanupCandidate[]) => void
  confirmUnverifiedRemoval: (candidate: WorkspaceCleanupCandidate) => void
  cancelConfirmRemove: () => void
  backToList: () => void
  agentStopRequest: WorkspaceCleanupAgentStopRequest | null
  confirmStopAgents: (candidates?: readonly WorkspaceCleanupCandidate[]) => void
  cancelStopAgents: () => void
}

type DeletionFlagState = Pick<WorktreeDeleteState, 'isDeleting' | 'executionHostId'>

export function filterWorkspaceCleanupRemovalCandidates(
  candidates: readonly WorkspaceCleanupCandidate[],
  deleteStateByWorktreeId: Record<string, DeletionFlagState | undefined>
): WorkspaceCleanupCandidate[] {
  return candidates.filter(
    (candidate) => !isWorkspaceCleanupRemovalBusy(candidate, deleteStateByWorktreeId)
  )
}

export function toCloudVmDeleteTarget(candidate: WorkspaceCleanupCandidate): CloudVmDeleteTarget {
  return { id: candidate.worktreeId, hostId: getWorkspaceCleanupCandidateHostId(candidate) }
}

export function isWorkspaceCleanupRemovalBusy(
  candidate: WorkspaceCleanupCandidate,
  deleteStateByWorktreeId: Record<string, DeletionFlagState | undefined>
): boolean {
  const hostId = resolveWorkspaceCleanupRemovalHostId(candidate)
  const qualifiedState = hostId
    ? deleteStateByWorktreeId[composeWorktreeHostIdentity(hostId, candidate.worktreeId)]
    : undefined
  const legacyState = deleteStateByWorktreeId[candidate.worktreeId]
  const legacyStateMatchesHost =
    legacyState?.executionHostId == null ||
    hostId === null ||
    legacyState.executionHostId === hostId
  return (
    qualifiedState?.isDeleting === true ||
    (legacyState?.isDeleting === true && legacyStateMatchesHost)
  )
}
