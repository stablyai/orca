import type { StateCreator } from 'zustand'
import type {
  WorkspaceSpaceAnalysis,
  WorkspaceSpaceAnalyzeResult,
  WorkspaceSpaceScanProgress,
  WorkspaceSpaceWorktreeMeasurement
} from '../../../../../shared/workspace-disk-space/workspace-space-types'
import type { WorktreeRemovalTarget } from '../../../../../shared/worktree/removal/removal'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { AppState } from '../../types'
import {
  clearedWorkspaceSpaceState,
  clearSupersededRetiredSpaceOwners,
  currentWorkspaceSpaceScopeKey,
  emptyWorkspaceSpaceAnalysis,
  isWorkspaceSpaceOwnedByEnvironments,
  isWorkspaceSpaceScanCancelled,
  recordRetiredSpaceOwners,
  removeDeletedWorkspaceSpaceMeasurements,
  removeDeletedWorktreesFromAnalysis,
  removeWorktreesFromWorkspaceSpaceState,
  retireDesktopWorkspaceSpaceState,
  sanitizeDesktopWorkspaceSpaceAnalysis,
  sanitizeDesktopWorkspaceSpaceMeasurements,
  workspaceSpaceErrorMessage
} from './workspace-space-scope'

type InFlightWorkspaceSpaceScan = {
  generation: number
  scopeKey: string
  cancelled: boolean
  removedDuringScan: (string | WorktreeRemovalTarget)[]
  promise: Promise<WorkspaceSpaceAnalysis>
}

let inFlightScan: InFlightWorkspaceSpaceScan | null = null
let retiredScanDrain: Promise<unknown> | null = null
let scanGeneration = 0
const activeHydrationRemovals = new Set<(string | WorktreeRemovalTarget)[]>()

export function hasInFlightWorkspaceSpaceScan(): boolean {
  return inFlightScan !== null
}

export type WorkspaceSpaceSlice = {
  workspaceSpaceAnalysis: WorkspaceSpaceAnalysis | null
  workspaceSpaceScopeKey: string | null
  workspaceSpaceScanProgress: WorkspaceSpaceScanProgress | null
  workspaceSpaceScanError: string | null
  workspaceSpaceScanning: boolean
  workspaceSpaceMeasurements: WorkspaceSpaceWorktreeMeasurement[]
  applyWorkspaceSpaceProgress: (progress: WorkspaceSpaceScanProgress) => void
  cancelWorkspaceSpaceScan: () => Promise<boolean>
  /** Stale-while-revalidate seed; true when the persisted analysis filled an empty slice. */
  hydrateWorkspaceSpaceFromCache: () => Promise<boolean>
  invalidateWorkspaceSpaceForEnvironments: (environmentIds: readonly string[]) => void
  refreshWorkspaceSpace: () => Promise<WorkspaceSpaceAnalysis>
  removeWorkspaceSpaceWorktrees: (
    worktreeTargets: readonly (string | WorktreeRemovalTarget)[]
  ) => void
}

export const createWorkspaceSpaceSlice: StateCreator<AppState, [], [], WorkspaceSpaceSlice> = (
  set,
  get
) => ({
  ...clearedWorkspaceSpaceState(),
  applyWorkspaceSpaceProgress: (progress) =>
    set((state) => {
      if (
        state.workspaceSpaceScanProgress?.scanId !== progress.scanId &&
        !state.workspaceSpaceScanning
      ) {
        return state
      }
      const sameScan = state.workspaceSpaceScanProgress?.scanId === progress.scanId
      const previousMeasurements = sameScan ? state.workspaceSpaceMeasurements : []
      const afterDeleteFilter =
        progress.completedMeasurements?.length && inFlightScan?.removedDuringScan.length
          ? removeDeletedWorkspaceSpaceMeasurements(
              progress.completedMeasurements,
              inFlightScan.removedDuringScan
            )
          : progress.completedMeasurements
      const incomingMeasurements =
        afterDeleteFilter?.length && !isWebClientLocation()
          ? sanitizeDesktopWorkspaceSpaceMeasurements(afterDeleteFilter, state, progress.startedAt)
          : afterDeleteFilter
      return {
        workspaceSpaceScanProgress: progress,
        workspaceSpaceScanning: true,
        workspaceSpaceMeasurements: incomingMeasurements?.length
          ? [...previousMeasurements, ...incomingMeasurements]
          : previousMeasurements
      }
    }),
  cancelWorkspaceSpaceScan: async () => {
    const queuedCancelled = Boolean(inFlightScan && !inFlightScan.cancelled)
    if (inFlightScan) {
      inFlightScan.cancelled = true
    }
    const cancelled = (await window.api.workspaceSpace.cancel()) || queuedCancelled
    if (cancelled) {
      get().recordFeatureInteraction?.('workspace-cleanup')
    }
    if (cancelled) {
      set((state) =>
        state.workspaceSpaceScanProgress
          ? {
              workspaceSpaceScanProgress: {
                ...state.workspaceSpaceScanProgress,
                state: 'cancelling',
                updatedAt: Date.now()
              }
            }
          : state
      )
    }
    return cancelled
  },
  hydrateWorkspaceSpaceFromCache: async () => {
    const scopeKey = currentWorkspaceSpaceScopeKey(get())
    const generation = scanGeneration
    const isStaleScope = (): boolean =>
      isWebClientLocation() && get().workspaceSpaceScopeKey !== scopeKey
    if (get().workspaceSpaceAnalysis !== null && isStaleScope()) {
      set({
        workspaceSpaceAnalysis: null,
        workspaceSpaceScopeKey: null,
        workspaceSpaceScanError: null,
        workspaceSpaceMeasurements: []
      })
    }
    const hasLiveAnalysis = (): boolean =>
      (get().workspaceSpaceAnalysis !== null && !isStaleScope()) ||
      get().workspaceSpaceScanning ||
      inFlightScan?.scopeKey === scopeKey
    if (hasLiveAnalysis()) {
      return false
    }
    const removedDuringHydration: (string | WorktreeRemovalTarget)[] = []
    activeHydrationRemovals.add(removedDuringHydration)
    let cached: Awaited<ReturnType<typeof window.api.workspaceSpace.getCachedAnalysis>>
    try {
      cached = await window.api.workspaceSpace.getCachedAnalysis()
    } catch {
      // Why: hydration is best-effort; a manual scan remains the recovery path.
      return false
    } finally {
      activeHydrationRemovals.delete(removedDuringHydration)
    }
    if (
      cached === null ||
      scanGeneration !== generation ||
      currentWorkspaceSpaceScopeKey(get()) !== scopeKey ||
      hasLiveAnalysis()
    ) {
      return false
    }
    const prunedCached =
      removedDuringHydration.length > 0
        ? removeDeletedWorktreesFromAnalysis(cached, removedDuringHydration)
        : cached
    const sanitized = isWebClientLocation()
      ? prunedCached
      : sanitizeDesktopWorkspaceSpaceAnalysis(prunedCached, get())
    if (sanitized === null) {
      return false
    }
    set({ workspaceSpaceAnalysis: sanitized, workspaceSpaceScopeKey: scopeKey })
    return true
  },
  invalidateWorkspaceSpaceForEnvironments: (environmentIds) => {
    if (environmentIds.length === 0) {
      const current = get().workspaceSpaceAnalysis
      if (!isWebClientLocation() && current && get().runtimeEnvironmentCatalogHydrated) {
        const sanitized = sanitizeDesktopWorkspaceSpaceAnalysis(current, get())
        if (sanitized !== current) {
          set({ workspaceSpaceAnalysis: sanitized })
        }
      }
      return
    }
    recordRetiredSpaceOwners(environmentIds)
    const invalidated = new Set(environmentIds)
    if (!isWebClientLocation()) {
      set((state) => retireDesktopWorkspaceSpaceState(state, invalidated))
      return
    }
    if (!isWorkspaceSpaceOwnedByEnvironments(get(), invalidated)) {
      return
    }
    scanGeneration += 1
    const previousScan = inFlightScan?.promise ?? null
    inFlightScan = null
    if (previousScan) {
      retiredScanDrain = previousScan.catch(() => {})
      void window.api.workspaceSpace?.cancel?.().catch(() => {})
    }
    set(clearedWorkspaceSpaceState())
  },
  refreshWorkspaceSpace: async () => {
    const scopeKey = currentWorkspaceSpaceScopeKey(get())
    if (inFlightScan?.scopeKey === scopeKey) {
      return inFlightScan.promise
    }
    const generation = scanGeneration
    get().recordFeatureInteraction?.('workspace-cleanup')
    set((state) => ({
      ...(isWebClientLocation() && state.workspaceSpaceScopeKey !== scopeKey
        ? { workspaceSpaceAnalysis: null }
        : {}),
      workspaceSpaceScopeKey: scopeKey,
      workspaceSpaceScanning: true,
      workspaceSpaceScanProgress: null,
      workspaceSpaceScanError: null,
      workspaceSpaceMeasurements: []
    }))
    // Resource Manager and Space share manual-scan IO; duplicate clicks join it.
    const removedDuringScan: (string | WorktreeRemovalTarget)[] = []
    let scanEntry: InFlightWorkspaceSpaceScan | null = null
    const runAnalyze = async (): Promise<WorkspaceSpaceAnalyzeResult> => {
      if (retiredScanDrain) {
        const drain = retiredScanDrain
        await drain
        if (retiredScanDrain === drain) {
          retiredScanDrain = null
        }
        if (
          scanEntry?.cancelled ||
          scanGeneration !== generation ||
          currentWorkspaceSpaceScopeKey(get()) !== scopeKey
        ) {
          return { ok: false, cancelled: true }
        }
      }
      return scanEntry?.cancelled
        ? { ok: false, cancelled: true }
        : window.api.workspaceSpace.analyze()
    }
    const promise = runAnalyze()
      .then((result) => {
        if (
          !result.ok ||
          scanEntry?.cancelled ||
          scanGeneration !== generation ||
          currentWorkspaceSpaceScopeKey(get()) !== scopeKey
        ) {
          throw new Error('Workspace space scan cancelled')
        }
        const prunedAnalysis =
          removedDuringScan.length > 0
            ? removeDeletedWorktreesFromAnalysis(result.analysis, removedDuringScan)
            : result.analysis
        const analysis = isWebClientLocation()
          ? prunedAnalysis
          : (sanitizeDesktopWorkspaceSpaceAnalysis(prunedAnalysis, get()) ??
            emptyWorkspaceSpaceAnalysis(prunedAnalysis.scannedAt))
        clearSupersededRetiredSpaceOwners(analysis.scannedAt)
        if (inFlightScan === scanEntry) {
          set({
            workspaceSpaceAnalysis: analysis,
            workspaceSpaceScopeKey: scopeKey,
            workspaceSpaceScanning: false,
            workspaceSpaceScanProgress: null,
            workspaceSpaceMeasurements: []
          })
        }
        return analysis
      })
      .catch((error: unknown) => {
        if (inFlightScan === scanEntry) {
          const scopeChanged =
            scanGeneration !== generation || currentWorkspaceSpaceScopeKey(get()) !== scopeKey
          set({
            ...(scopeChanged ? { workspaceSpaceScopeKey: null } : {}),
            workspaceSpaceScanError:
              isWorkspaceSpaceScanCancelled(error) || scopeChanged
                ? null
                : workspaceSpaceErrorMessage(error),
            workspaceSpaceScanning: false,
            workspaceSpaceScanProgress: null,
            workspaceSpaceMeasurements: []
          })
        }
        throw error
      })
      .finally(() => {
        if (inFlightScan === scanEntry) {
          inFlightScan = null
        }
      })
    scanEntry = { generation, scopeKey, cancelled: false, removedDuringScan, promise }
    inFlightScan = scanEntry
    return promise
  },
  removeWorkspaceSpaceWorktrees: (worktreeTargets) => {
    if (worktreeTargets.length > 0) {
      for (const pending of activeHydrationRemovals) {
        pending.push(...worktreeTargets)
      }
      inFlightScan?.removedDuringScan.push(...worktreeTargets)
      get().recordFeatureInteraction?.('workspace-cleanup')
    }
    set((state) => removeWorktreesFromWorkspaceSpaceState(state, worktreeTargets))
  }
})
