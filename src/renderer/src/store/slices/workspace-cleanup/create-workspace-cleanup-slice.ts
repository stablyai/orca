import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import {
  WORKSPACE_CLEANUP_CLASSIFIER_VERSION,
  type WorkspaceCleanupCandidate,
  type WorkspaceCleanupDismissal,
  type WorkspaceCleanupScanArgs,
  type WorkspaceCleanupScanProgress,
  type WorkspaceCleanupScanResult,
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
  type WorkspaceCleanupRemoveOptions,
  type WorkspaceCleanupRemoveResult
} from './workspace-cleanup-removal'
import { applyWorkspaceCleanupGitEvidence } from '@/components/workspace-cleanup/candidate-evidence/workspace-cleanup-git-evidence'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

type WorkspaceCleanupViewedCandidate = {
  viewedAt: number
  fingerprint: string
}

export type WorkspaceCleanupGitAttemptedState = {
  revision: number
  scannedAt: number
  identities: readonly string[]
}

export type WorkspaceCleanupMergeGitEvidenceArgs = {
  revision: number
  scannedAt: number
  candidates: readonly WorkspaceCleanupCandidate[]
  attemptedIdentities?: readonly string[]
}

const unverifiedRemovalConsentByStore = new WeakMap<() => AppState, Map<string, string>>()

export type WorkspaceCleanupSlice = {
  workspaceCleanupScan: WorkspaceCleanupScanResult | null
  workspaceCleanupScanRevision: number
  workspaceCleanupScanSettledAt: number | null
  workspaceCleanupScanFleetSignature: string | null
  workspaceCleanupGitAttempted: WorkspaceCleanupGitAttemptedState | null
  workspaceCleanupProgress: WorkspaceCleanupScanProgress | null
  workspaceCleanupLoading: boolean
  workspaceCleanupError: string | null
  workspaceCleanupDismissals: Record<string, WorkspaceCleanupDismissal>
  workspaceCleanupViewedCandidates: Record<string, WorkspaceCleanupViewedCandidate>
  scanWorkspaceCleanup: (args?: WorkspaceCleanupScanArgs) => Promise<WorkspaceCleanupScanResult>
  hydrateWorkspaceCleanupFromCache: () => Promise<boolean>
  mergeWorkspaceCleanupGitEvidence: (args: WorkspaceCleanupMergeGitEvidenceArgs) => void
  refreshWorkspaceCleanupLocalEvidence: () => Promise<void>
  markWorkspaceCleanupCandidateViewed: (candidate: WorkspaceCleanupCandidate) => void
  dismissWorkspaceCleanupCandidates: (
    candidates: readonly WorkspaceCleanupCandidate[]
  ) => Promise<void>
  /** Undo "Ignore" for these rows only; other hosts' copies of the same worktree stay ignored. */
  restoreWorkspaceCleanupCandidates: (
    candidates: readonly WorkspaceCleanupCandidate[]
  ) => Promise<void>
  resetWorkspaceCleanupDismissals: () => Promise<void>
  beginUnverifiedRemovalConsent: (identity: string) => string | null
  removeWorkspaceCleanupCandidates: (
    worktreeIds: readonly string[],
    options?: WorkspaceCleanupRemoveOptions
  ) => Promise<WorkspaceCleanupRemoveResult>
}

const VIEWED_FROM_CLEANUP_MS = 2 * 60 * 60 * 1000

export const createWorkspaceCleanupSlice: StateCreator<AppState, [], [], WorkspaceCleanupSlice> = (
  set,
  get
) => ({
  workspaceCleanupScan: null,
  workspaceCleanupScanRevision: 0,
  workspaceCleanupScanSettledAt: null,
  workspaceCleanupScanFleetSignature: null,
  workspaceCleanupGitAttempted: null,
  workspaceCleanupProgress: null,
  workspaceCleanupLoading: false,
  workspaceCleanupError: null,
  workspaceCleanupDismissals: {},
  workspaceCleanupViewedCandidates: {},
  scanWorkspaceCleanup: (args) => scanWorkspaceCleanup(get, set, args),
  hydrateWorkspaceCleanupFromCache: () =>
    hydrateWorkspaceCleanupScanFromCache({
      hasLiveScanState: () => get().workspaceCleanupScan !== null || get().workspaceCleanupLoading,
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
  mergeWorkspaceCleanupGitEvidence: ({ revision, scannedAt, candidates, attemptedIdentities }) => {
    set((state) => {
      const scan = state.workspaceCleanupScan
      if (
        scan === null ||
        state.workspaceCleanupLoading ||
        state.workspaceCleanupScanRevision !== revision ||
        scan.scannedAt !== scannedAt
      ) {
        return state
      }
      let nextCandidates = scan.candidates
      if (candidates.length > 0) {
        const evidenceByIdentity = new Map<string, WorkspaceCleanupCandidate>()
        for (const candidate of candidates) {
          evidenceByIdentity.set(getWorkspaceCleanupCandidateIdentity(candidate), candidate)
        }
        const merged = applyWorkspaceCleanupGitEvidence(scan.candidates, evidenceByIdentity)
        const changed = merged.some((candidate, index) => candidate !== scan.candidates[index])
        if (changed) {
          nextCandidates = [...merged]
        }
      }
      let nextAttempted = state.workspaceCleanupGitAttempted
      if (attemptedIdentities && attemptedIdentities.length > 0) {
        const existing =
          state.workspaceCleanupGitAttempted?.revision === revision &&
          state.workspaceCleanupGitAttempted.scannedAt === scannedAt
            ? state.workspaceCleanupGitAttempted.identities
            : []
        const mergedSet = new Set(existing)
        for (const identity of attemptedIdentities) {
          mergedSet.add(identity)
        }
        if (mergedSet.size !== existing.length || state.workspaceCleanupGitAttempted === null) {
          nextAttempted = { revision, scannedAt, identities: [...mergedSet] }
        }
      }
      if (
        nextCandidates === scan.candidates &&
        nextAttempted === state.workspaceCleanupGitAttempted
      ) {
        return state
      }
      return {
        workspaceCleanupScan:
          nextCandidates === scan.candidates ? scan : { ...scan, candidates: nextCandidates },
        workspaceCleanupScanSettledAt:
          nextCandidates === scan.candidates ? state.workspaceCleanupScanSettledAt : Date.now(),
        workspaceCleanupGitAttempted: nextAttempted
      }
    })
  },
  refreshWorkspaceCleanupLocalEvidence: async () => {
    const startState = get()
    const scan = startState.workspaceCleanupScan
    const revision = startState.workspaceCleanupScanRevision
    if (scan === null || startState.workspaceCleanupLoading) {
      return
    }
    const enriched = await enrichWorkspaceCleanupCandidates(scan.candidates, get())
    set((state) => {
      if (
        state.workspaceCleanupLoading ||
        state.workspaceCleanupScan === null ||
        state.workspaceCleanupScanRevision !== revision ||
        state.workspaceCleanupScan.scannedAt !== scan.scannedAt
      ) {
        return state
      }
      // Preserve any Git evidence merged while local enrichment awaited terminal probes.
      const currentByIdentity = new Map(
        state.workspaceCleanupScan.candidates.map((candidate) => [
          getWorkspaceCleanupCandidateIdentity(candidate),
          candidate
        ])
      )
      const reconciled = applyWorkspaceCleanupGitEvidence(enriched, currentByIdentity).map(
        (candidate) => applyWorkspaceCleanupDismissal(candidate, state.workspaceCleanupDismissals)
      )
      return {
        workspaceCleanupScan: { ...state.workspaceCleanupScan, candidates: reconciled }
      }
    })
  },
  markWorkspaceCleanupCandidateViewed: (candidate) => {
    const now = Date.now()
    set((state) => ({
      workspaceCleanupViewedCandidates: {
        ...Object.fromEntries(
          Object.entries(state.workspaceCleanupViewedCandidates).filter(
            ([, viewed]) => now - viewed.viewedAt <= VIEWED_FROM_CLEANUP_MS
          )
        ),
        [candidate.worktreeId]: {
          viewedAt: now,
          fingerprint: candidate.fingerprint
        }
      }
    }))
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
    const migrated: WorkspaceCleanupDismissal[] = (scan?.candidates ?? []).flatMap((candidate) => {
      const legacy = dismissals[candidate.worktreeId]
      const identity = getWorkspaceCleanupCandidateIdentity(candidate)
      return legacy &&
        worktreeIds.has(candidate.worktreeId) &&
        !restored.has(identity) &&
        !dismissals[identity]
        ? [{ ...legacy, executionHostId: getWorkspaceCleanupCandidateHostId(candidate) }]
        : []
    })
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
  beginUnverifiedRemovalConsent: (identity) => {
    const existing = unverifiedRemovalConsentByStore.get(get) ?? new Map<string, string>()
    unverifiedRemovalConsentByStore.set(get, existing)
    if (existing.has(identity)) {
      return null
    }
    const attemptId = createBrowserUuid()
    existing.set(identity, attemptId)
    return attemptId
  },
  removeWorkspaceCleanupCandidates: (worktreeIds, options) =>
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
})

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
