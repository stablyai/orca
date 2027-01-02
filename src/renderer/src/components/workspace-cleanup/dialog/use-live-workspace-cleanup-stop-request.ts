import { useEffect, useMemo } from 'react'
import type { WorkspaceCleanupCandidate } from '#shared/workspace-cleanup/workspace-cleanup'
import { getLiveWorkspaceCleanupConfirmCandidates } from '../browse/workspace-cleanup-presets'
import type { WorkspaceCleanupRemovalController } from '../removal/use-workspace-cleanup-removal'

/** The stop-agents question for the rows still picked; leaves that step once no row is left. */
export function useLiveWorkspaceCleanupStopRequest(
  removal: WorkspaceCleanupRemovalController,
  liveConfirmCandidates: readonly WorkspaceCleanupCandidate[],
  liveSelection: ReadonlySet<string>
): {
  stopRequest: WorkspaceCleanupRemovalController['agentStopRequest']
  stopEmptied: boolean
} {
  // The stop-agents screen lists only rows that are still live picks; a retry keeps its own row.
  const stopRequest = useMemo(() => {
    const request = removal.agentStopRequest
    return request && !request.unverifiedCandidate
      ? {
          ...request,
          candidates: getLiveWorkspaceCleanupConfirmCandidates(
            request.candidates,
            liveConfirmCandidates,
            liveSelection
          )
        }
      : request
  }, [liveConfirmCandidates, liveSelection, removal.agentStopRequest])
  const stopEmptied =
    stopRequest !== null && !stopRequest.unverifiedCandidate && stopRequest.candidates.length === 0
  const { backToList, cancelStopAgents } = removal
  const nothingLeftToConfirm = liveConfirmCandidates.length === 0
  useEffect(() => {
    if (!stopEmptied) {
      return
    }
    // Why: with nothing left to delete, go back to the list (ticks kept) instead of a dead-end prompt.
    if (nothingLeftToConfirm) {
      backToList()
    } else {
      cancelStopAgents()
    }
  }, [backToList, cancelStopAgents, nothingLeftToConfirm, stopEmptied])
  return { stopRequest, stopEmptied }
}
