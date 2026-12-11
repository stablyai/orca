import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type {
  WorkspaceCleanupCandidate,
  WorkspaceCleanupDismissal,
  WorkspaceCleanupScanArgs,
  WorkspaceCleanupScanProgress,
  WorkspaceCleanupScanResult
} from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import type {
  WorkspaceCleanupRemoveOptions,
  WorkspaceCleanupRemoveResult
} from './workspace-cleanup-removal'
import type { WorkspaceCleanupLazyActions } from './workspace-cleanup-lazy-actions-impl'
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
) => {
  let loaded: WorkspaceCleanupLazyActions | null = null
  let pending: Promise<WorkspaceCleanupLazyActions> | null = null

  const loadActions = (): Promise<WorkspaceCleanupLazyActions> => {
    if (loaded) {
      return Promise.resolve(loaded)
    }
    if (!pending) {
      pending = import('./workspace-cleanup-lazy-actions-impl').then(
        ({ createWorkspaceCleanupLazyActions }) => {
          loaded = createWorkspaceCleanupLazyActions(set, get, unverifiedRemovalConsentByStore)
          return loaded
        }
      )
    }
    return pending
  }

  return {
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
    scanWorkspaceCleanup: async (args) => (await loadActions()).scanWorkspaceCleanup(args),
    hydrateWorkspaceCleanupFromCache: async () =>
      (await loadActions()).hydrateWorkspaceCleanupFromCache(),
    mergeWorkspaceCleanupGitEvidence: ({
      revision,
      scannedAt,
      candidates,
      attemptedIdentities
    }) => {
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
          const evidenceByIdentity = new Map(
            candidates.map((c) => [getWorkspaceCleanupCandidateIdentity(c), c] as const)
          )
          const merged = applyWorkspaceCleanupGitEvidence(scan.candidates, evidenceByIdentity)
          if (merged.some((candidate, index) => candidate !== scan.candidates[index])) {
            nextCandidates = [...merged]
          }
        }
        let nextAttempted = state.workspaceCleanupGitAttempted
        if (attemptedIdentities && attemptedIdentities.length > 0) {
          const existing =
            nextAttempted?.revision === revision && nextAttempted.scannedAt === scannedAt
              ? nextAttempted.identities
              : []
          const mergedSet = new Set([...existing, ...attemptedIdentities])
          if (mergedSet.size !== existing.length || nextAttempted === null) {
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
          workspaceCleanupGitAttempted: nextAttempted
        }
      })
    },
    refreshWorkspaceCleanupLocalEvidence: async () =>
      (await loadActions()).refreshWorkspaceCleanupLocalEvidence(),
    markWorkspaceCleanupCandidateViewed: (candidate) => {
      const now = Date.now()
      set((state) => ({
        workspaceCleanupViewedCandidates: {
          ...Object.fromEntries(
            Object.entries(state.workspaceCleanupViewedCandidates).filter(
              ([, viewed]) => now - viewed.viewedAt <= VIEWED_FROM_CLEANUP_MS
            )
          ),
          [getWorkspaceCleanupCandidateIdentity(candidate)]: {
            viewedAt: now,
            fingerprint: candidate.fingerprint
          }
        }
      }))
    },
    dismissWorkspaceCleanupCandidates: async (candidates) =>
      (await loadActions()).dismissWorkspaceCleanupCandidates(candidates),
    restoreWorkspaceCleanupCandidates: async (candidates) =>
      (await loadActions()).restoreWorkspaceCleanupCandidates(candidates),
    resetWorkspaceCleanupDismissals: async () =>
      (await loadActions()).resetWorkspaceCleanupDismissals(),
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
    removeWorkspaceCleanupCandidates: async (worktreeIds, options) =>
      (await loadActions()).removeWorkspaceCleanupCandidates(worktreeIds, options)
  }
}
