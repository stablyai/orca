import { useCallback, useState } from 'react'
import { useAppStore } from '@/store'
import type { WorkspaceCleanupCandidate } from '../../../../../../shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { getWorkspaceCleanupAgentEvidence } from '@/store/slices/workspace-cleanup/workspace-cleanup-agent-evidence'
import { withWorkspaceCleanupAgentStopApproval } from './workspace-cleanup-agent-stop-approval'

export type WorkspaceCleanupAgentStopRequest = {
  candidates: WorkspaceCleanupCandidate[]
  unverifiedCandidate: WorkspaceCleanupCandidate | null
}

export type WorkspaceCleanupAgentStopGate = {
  request: WorkspaceCleanupAgentStopRequest | null
  /** Read live agents at delete time; return approved candidates or show/refresh stop confirmation for unapproved agents. */
  approve: (
    candidates: readonly WorkspaceCleanupCandidate[],
    unverifiedCandidate: WorkspaceCleanupCandidate | null
  ) => WorkspaceCleanupCandidate[] | null
  clear: () => void
}

export function useWorkspaceCleanupAgentStopGate(): WorkspaceCleanupAgentStopGate {
  const [request, setRequest] = useState<WorkspaceCleanupAgentStopRequest | null>(null)

  const approve = useCallback<WorkspaceCleanupAgentStopGate['approve']>(
    (candidates, unverifiedCandidate) => {
      // A scan can see another host for this ID that the catalog does not yet list.
      const state = useAppStore.getState()
      const ids = new Set(candidates.map((candidate) => candidate.worktreeId))
      const selected = new Set(candidates.map(getWorkspaceCleanupCandidateIdentity))
      const siblings = state.workspaceCleanupScan?.candidates.filter(
        (row) => ids.has(row.worktreeId) && !selected.has(getWorkspaceCleanupCandidateIdentity(row))
      )
      const agentEvidence = getWorkspaceCleanupAgentEvidence(
        state,
        siblings?.length ? [...candidates, ...siblings] : candidates
      )
      const approvedIdentities = new Set(
        request && isSameAction(request, unverifiedCandidate)
          ? request.candidates.map(getWorkspaceCleanupCandidateIdentity)
          : []
      )
      const liveCandidates = candidates.filter(
        (candidate) =>
          agentEvidence.get(getWorkspaceCleanupCandidateIdentity(candidate))?.status === 'live'
      )
      if (
        liveCandidates.some(
          (candidate) => !approvedIdentities.has(getWorkspaceCleanupCandidateIdentity(candidate))
        )
      ) {
        setRequest({ candidates: liveCandidates, unverifiedCandidate })
        return null
      }
      setRequest(null)
      return candidates.map((candidate) =>
        withWorkspaceCleanupAgentStopApproval(
          candidate,
          approvedIdentities.has(getWorkspaceCleanupCandidateIdentity(candidate))
        )
      )
    },
    [request]
  )

  const clear = useCallback(() => setRequest(null), [])

  return { request, approve, clear }
}

function isSameAction(
  request: WorkspaceCleanupAgentStopRequest,
  unverifiedCandidate: WorkspaceCleanupCandidate | null
): boolean {
  if (request.unverifiedCandidate === null || unverifiedCandidate === null) {
    return request.unverifiedCandidate === unverifiedCandidate
  }
  return (
    getWorkspaceCleanupCandidateIdentity(request.unverifiedCandidate) ===
    getWorkspaceCleanupCandidateIdentity(unverifiedCandidate)
  )
}
