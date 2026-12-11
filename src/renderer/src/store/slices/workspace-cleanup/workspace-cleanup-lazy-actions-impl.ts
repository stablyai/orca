import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import {
  WORKSPACE_CLEANUP_CLASSIFIER_VERSION,
  type WorkspaceCleanupCandidate,
  type WorkspaceCleanupDismissal,
  type WorkspaceCleanupScanArgs,
  type WorkspaceCleanupUnverifiedRemovalConsent
} from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import {
  getWorkspaceCleanupCandidateHostId,
  getWorkspaceCleanupCandidateIdentity
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { hydrateWorkspaceCleanupScanFromCache } from './workspace-cleanup-cache-hydration'
import {
  applyWorkspaceCleanupDismissal,
  enrichWorkspaceCleanupCandidates
} from './workspace-cleanup-candidate-enrichment'
import { scanWorkspaceCleanup } from './workspace-cleanup-scan-lifecycle'
import {
  removeWorkspaceCleanupCandidates,
  type WorkspaceCleanupRemoveOptions
} from './workspace-cleanup-removal'
import { applyWorkspaceCleanupGitEvidence } from '@/components/workspace-cleanup/candidate-evidence/workspace-cleanup-git-evidence'
import type { WorkspaceCleanupSlice } from './create-workspace-cleanup-slice'

type WorkspaceCleanupSet = Parameters<StateCreator<AppState, [], [], WorkspaceCleanupSlice>>[0]
type WorkspaceCleanupGet = Parameters<StateCreator<AppState, [], [], WorkspaceCleanupSlice>>[1]

const localRefreshTokenByStore = new WeakMap<() => AppState, number>()

export type WorkspaceCleanupLazyActions = Pick<
  WorkspaceCleanupSlice,
  | 'scanWorkspaceCleanup'
  | 'hydrateWorkspaceCleanupFromCache'
  | 'refreshWorkspaceCleanupLocalEvidence'
  | 'dismissWorkspaceCleanupCandidates'
  | 'restoreWorkspaceCleanupCandidates'
  | 'resetWorkspaceCleanupDismissals'
  | 'removeWorkspaceCleanupCandidates'
>

export function createWorkspaceCleanupLazyActions(
  set: WorkspaceCleanupSet,
  get: WorkspaceCleanupGet,
  unverifiedRemovalConsentByStore: WeakMap<() => AppState, Map<string, string>>
): WorkspaceCleanupLazyActions {
  return {
    scanWorkspaceCleanup: (args?: WorkspaceCleanupScanArgs) => scanWorkspaceCleanup(get, set, args),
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
    dismissWorkspaceCleanupCandidates: async (candidates) => {
      const now = Date.now()
      const dismissals = candidates.map((candidate) => ({
        worktreeId: candidate.worktreeId,
        executionHostId: getWorkspaceCleanupCandidateHostId(candidate),
        dismissedAt: now,
        fingerprint: candidate.fingerprint,
        classifierVersion: WORKSPACE_CLEANUP_CLASSIFIER_VERSION
      }))
      set((state) => {
        const next = { ...state.workspaceCleanupDismissals }
        for (const dismissal of dismissals) {
          next[getWorkspaceCleanupCandidateIdentity(dismissal)] = dismissal
        }
        return withWorkspaceCleanupDismissals(state, next)
      })
      await window.api.workspaceCleanup.dismiss({ dismissals })
    },
    restoreWorkspaceCleanupCandidates: async (candidates) => {
      const { workspaceCleanupDismissals: dismissals, workspaceCleanupScan: scan } = get()
      const restored = new Set(candidates.map(getWorkspaceCleanupCandidateIdentity))
      const worktreeIds = new Set(candidates.map((candidate) => candidate.worktreeId))
      // Legacy dismissals are keyed by bare worktree id and cover every host; drop that key too or the row stays ignored.
      const restoredDismissalKeys = [...restored, ...worktreeIds]
      // Re-key a dropped legacy dismissal onto the other hosts it covered so only the restored row un-ignores.
      const migrated: WorkspaceCleanupDismissal[] = (scan?.candidates ?? []).flatMap(
        (candidate) => {
          const legacy = dismissals[candidate.worktreeId]
          const identity = getWorkspaceCleanupCandidateIdentity(candidate)
          return legacy &&
            worktreeIds.has(candidate.worktreeId) &&
            !restored.has(identity) &&
            !dismissals[identity]
            ? [{ ...legacy, executionHostId: getWorkspaceCleanupCandidateHostId(candidate) }]
            : []
        }
      )
      // Persist first: a failed restore must not leave the row eligible for bulk delete.
      await window.api.workspaceCleanup.dismiss({ dismissals: migrated, restoredDismissalKeys })
      set((state) => {
        const next = { ...state.workspaceCleanupDismissals }
        for (const key of restoredDismissalKeys) {
          delete next[key]
        }
        for (const dismissal of migrated) {
          next[getWorkspaceCleanupCandidateIdentity(dismissal)] = dismissal
        }
        return withWorkspaceCleanupDismissals(state, next)
      })
    },
    resetWorkspaceCleanupDismissals: async () => {
      set((state) => withWorkspaceCleanupDismissals(state, {}))
      await window.api.workspaceCleanup.clearDismissals()
    },
    removeWorkspaceCleanupCandidates: (
      worktreeIds: readonly string[],
      options?: WorkspaceCleanupRemoveOptions
    ) =>
      removeWorkspaceCleanupCandidates(get, set, worktreeIds, {
        ...options,
        getConsentAttemptId: (identity) => unverifiedRemovalConsentByStore.get(get)?.get(identity)
      }).finally(() => {
        const consent = options?.unverifiedRemovalConsent as
          | WorkspaceCleanupUnverifiedRemovalConsent
          | undefined
        if (
          consent &&
          unverifiedRemovalConsentByStore.get(get)?.get(consent.identity) === consent.attemptId
        ) {
          unverifiedRemovalConsentByStore.get(get)?.delete(consent.identity)
        }
      })
  }
}

// Streamed frames merge from the progress copy, so both copies must carry the new dismissal state.
function withWorkspaceCleanupDismissals(
  state: AppState,
  dismissals: Record<string, WorkspaceCleanupDismissal>
): Pick<
  AppState,
  'workspaceCleanupDismissals' | 'workspaceCleanupScan' | 'workspaceCleanupProgress'
> {
  const reconcile = <T extends { candidates: WorkspaceCleanupCandidate[] }>(
    snapshot: T | null
  ): T | null =>
    snapshot && {
      ...snapshot,
      candidates: snapshot.candidates.map((candidate) =>
        applyWorkspaceCleanupDismissal(candidate, dismissals)
      )
    }
  return {
    workspaceCleanupDismissals: dismissals,
    workspaceCleanupScan: reconcile(state.workspaceCleanupScan),
    workspaceCleanupProgress: reconcile(state.workspaceCleanupProgress)
  }
}
