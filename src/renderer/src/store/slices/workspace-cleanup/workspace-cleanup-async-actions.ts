import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { applyWorkspaceCleanupGitEvidence } from '@/components/workspace-cleanup/candidate-evidence/workspace-cleanup-git-evidence'
import { hydrateWorkspaceCleanupScanFromCache } from './workspace-cleanup-cache-hydration'
import { enrichWorkspaceCleanupCandidates } from './workspace-cleanup-candidate-enrichment'
import { applyWorkspaceCleanupDismissal } from './workspace-cleanup-dismissal'
import { scanWorkspaceCleanup } from './workspace-cleanup-scan-lifecycle'
import { removeWorkspaceCleanupCandidates } from './workspace-cleanup-removal'
import type { WorkspaceCleanupSlice } from './create-workspace-cleanup-slice'

type Set = Parameters<StateCreator<AppState>>[0]
type Get = Parameters<StateCreator<AppState>>[1]

const localRefreshTokenByStore = new WeakMap<() => AppState, number>()

// Promise-only cleanup actions; the slice loads this chunk on first call instead of at boot.
export function createWorkspaceCleanupAsyncActions(
  set: Set,
  get: Get,
  getConsentAttemptId: (identity: string) => string | undefined
): Pick<
  WorkspaceCleanupSlice,
  | 'scanWorkspaceCleanup'
  | 'hydrateWorkspaceCleanupFromCache'
  | 'refreshWorkspaceCleanupLocalEvidence'
  | 'removeWorkspaceCleanupCandidates'
> {
  return {
    scanWorkspaceCleanup: (args) => scanWorkspaceCleanup(get, set, args),
    hydrateWorkspaceCleanupFromCache: () =>
      hydrateWorkspaceCleanupScanFromCache({
        hasLiveScanState: () =>
          get().workspaceCleanupScan !== null || get().workspaceCleanupLoading,
        enrich: (candidates) => enrichWorkspaceCleanupCandidates(candidates, get()),
        apply: (scan) =>
          set((state) => ({
            workspaceCleanupScan: scan,
            workspaceCleanupScanRevision: state.workspaceCleanupScanRevision + 1,
            workspaceCleanupScanSettledAt: null,
            workspaceCleanupScanFleetSignature: null,
            workspaceCleanupGitAttempted: null
          }))
      }),
    refreshWorkspaceCleanupLocalEvidence: async () => {
      const { workspaceCleanupScan: scan, workspaceCleanupScanRevision: revision } = get()
      if (scan === null || get().workspaceCleanupLoading) {
        return
      }
      const requestId = (localRefreshTokenByStore.get(get) ?? 0) + 1
      localRefreshTokenByStore.set(get, requestId)
      const enriched = await enrichWorkspaceCleanupCandidates(scan.candidates, get())
      set((state) => {
        const liveScan = state.workspaceCleanupScan
        if (
          localRefreshTokenByStore.get(get) !== requestId ||
          state.workspaceCleanupLoading ||
          liveScan === null ||
          state.workspaceCleanupScanRevision !== revision ||
          liveScan.scannedAt !== scan.scannedAt
        ) {
          return state
        }
        // Preserve concurrent Git evidence and never resurrect rows removed while local probes ran.
        const currentByIdentity = new Map(
          liveScan.candidates.map((c) => [getWorkspaceCleanupCandidateIdentity(c), c] as const)
        )
        const liveEnriched = enriched.filter((c) =>
          currentByIdentity.has(getWorkspaceCleanupCandidateIdentity(c))
        )
        const reconciled = applyWorkspaceCleanupGitEvidence(liveEnriched, currentByIdentity).map(
          (candidate) => applyWorkspaceCleanupDismissal(candidate, state.workspaceCleanupDismissals)
        )
        return { workspaceCleanupScan: { ...liveScan, candidates: reconciled } }
      })
    },
    removeWorkspaceCleanupCandidates: (worktreeIds, options) =>
      removeWorkspaceCleanupCandidates(get, set, worktreeIds, {
        ...options,
        getConsentAttemptId
      })
  }
}
