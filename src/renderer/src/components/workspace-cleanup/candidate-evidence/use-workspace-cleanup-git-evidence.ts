import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'

import { getWorkspaceCleanupCandidateIdentity } from '#shared/workspace-cleanup/workspace-cleanup-host-identity'
import {
  buildQueuedWorkspaceCleanupGitEvidenceTargets,
  hasWorkspaceCleanupGitEvidence
} from '@/store/slices/workspace-cleanup/workspace-cleanup-git-evidence'
import type { WorkspaceCleanupCandidate } from '#shared/workspace-cleanup/workspace-cleanup'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import { useAppStore } from '@/store'
import {
  cancelWorkspaceCleanupHostScan,
  scanWorkspaceCleanupHosts
} from '@/store/slices/workspace-cleanup/workspace-cleanup-host-scan'
import { appStoreActions } from '@/store/actions'
import { WorkspaceCleanupEvidenceRows } from './workspace-cleanup-evidence-rows'

type WorkspaceCleanupGitEvidenceState = {
  /** Focused re-scan results, keyed by host-qualified identity. */
  evidenceByIdentity: ReadonlyMap<string, WorkspaceCleanupCandidate>
  pendingWorktreeIds: ReadonlySet<string>
  checkedCount: number
  totalCount: number
  /** True once the layout pass has evaluated the current snapshot (even if zero targets needed checking). */
  checksSettled: boolean
}

const EMPTY_EVIDENCE: WorkspaceCleanupGitEvidenceState = {
  evidenceByIdentity: new Map(),
  pendingWorktreeIds: new Set(),
  checkedCount: 0,
  totalCount: 0,
  checksSettled: false
}

function getSnapshotKey(scanRevision: number, scannedAt: number | null): string | null {
  return scannedAt === null ? null : `${scanRevision}:${scannedAt}`
}

function readPersistedAttemptedIdentities(
  scanRevision: number,
  scannedAt: number | null
): Set<string> {
  if (scannedAt === null) {
    return new Set()
  }
  const attempted = useAppStore.getState().workspaceCleanupGitAttempted
  if (attempted?.revision === scanRevision && attempted.scannedAt === scannedAt) {
    return new Set(attempted.identities)
  }
  return new Set()
}

/** Fill deferred Git evidence in targeted batches without blocking initial browse rendering. */
export function useWorkspaceCleanupGitEvidence({
  enabled,
  candidates,
  scannedAt,
  scanRevision = 0
}: {
  enabled: boolean
  candidates: readonly WorkspaceCleanupCandidate[]
  scannedAt: number | null
  scanRevision?: number
}): WorkspaceCleanupGitEvidenceState {
  const mountedRef = useMountedRef()
  const mergeGitEvidence = appStoreActions.mergeWorkspaceCleanupGitEvidence
  const snapshotKey = getSnapshotKey(scanRevision, scannedAt)
  const [state, setState] = useState<WorkspaceCleanupGitEvidenceState>(EMPTY_EVIDENCE)
  const evidenceRef = useRef(new Map<string, WorkspaceCleanupCandidate>())
  const attemptedIdentitiesRef = useRef<Set<string>>(
    readPersistedAttemptedIdentities(scanRevision, scannedAt)
  )
  const rowsRef = useRef(new WorkspaceCleanupEvidenceRows())
  const catalogPassRef = useRef<string | undefined>(undefined)
  const activeScanIdRef = useRef<string | null>(null)
  const enabledRef = useRef(enabled)
  const snapshotKeyRef = useRef<string | null>(snapshotKey)
  const snapshotMetaRef = useRef({ scanRevision, scannedAt })
  const evaluatedSnapshotKeyRef = useRef<string | null>(null)
  const publishedSettledRef = useRef(false)
  // Late results from a cleared Git filter must not resurrect its pending banner.
  const generationRef = useRef(0)

  // Repeated stream publications must reuse unchanged Map/Set identities to avoid subscriber churn.
  const publishDirtyRef = useRef(false)
  const publish = useCallback(() => {
    if (!mountedRef.current || !publishDirtyRef.current) {
      return
    }
    publishDirtyRef.current = false
    const rows = rowsRef.current
    const pendingWorktreeIds = rows.pendingWorktreeIds()
    const checksSettled =
      enabledRef.current &&
      evaluatedSnapshotKeyRef.current !== null &&
      evaluatedSnapshotKeyRef.current === snapshotKeyRef.current &&
      pendingWorktreeIds.size === 0
    publishedSettledRef.current = checksSettled
    setState({
      evidenceByIdentity: new Map(evidenceRef.current),
      pendingWorktreeIds,
      checkedCount: rows.checkedCount,
      totalCount: rows.totalCount,
      checksSettled
    })
  }, [mountedRef])

  const pump = useCallback(() => {
    const rows = rowsRef.current
    if (rows.isRequestActive || !rows.hasQueued) {
      publish()
      return
    }
    const generation = generationRef.current
    const { scanRevision: batchRevision, scannedAt: batchScannedAt } = snapshotMetaRef.current
    const batch = rows.startBatch()
    const worktreeIds = batch.map((entry) => entry.worktreeId)
    const batchAcceptedByIdentity = new Map<string, WorkspaceCleanupCandidate>()
    const scanId = createBrowserUuid()
    activeScanIdRef.current = scanId
    const catalogPassId = catalogPassRef.current ?? scanId
    catalogPassRef.current = rows.hasQueued ? catalogPassId : undefined
    publishDirtyRef.current = true
    const acceptCandidates = (nextCandidates: readonly WorkspaceCleanupCandidate[]): void => {
      if (generation !== generationRef.current) {
        return
      }
      for (const candidate of nextCandidates) {
        if (!rows.isRequested(candidate.worktreeId)) {
          continue
        }
        const identity = getWorkspaceCleanupCandidateIdentity(candidate)
        evidenceRef.current.set(identity, candidate)
        batchAcceptedByIdentity.set(identity, candidate)
        attemptedIdentitiesRef.current.add(identity)
        rows.markAnswered(candidate.worktreeId, identity)
        publishDirtyRef.current = true
      }
      publish()
    }
    let batchSettled = false
    void scanWorkspaceCleanupHosts(
      { worktreeIds, scanId, catalogPassId },
      useAppStore.getState(),
      (progress) => acceptCandidates(progress.candidates)
    )
      .then((result) => {
        batchSettled = true
        acceptCandidates(result.candidates)
      })
      .catch(() => {
        // Failures remain Not checked; keep in-memory attempts to prevent retry loops while open.
      })
      .finally(() => {
        if (activeScanIdRef.current === scanId) {
          activeScanIdRef.current = null
        }
        rows.endRequest(batch)
        if (generation === generationRef.current) {
          if (rows.endBatch(batch)) {
            publishDirtyRef.current = true
          }
          for (const identity of batch.flatMap((entry) => entry.identities)) {
            attemptedIdentitiesRef.current.add(identity)
          }
          // Flush merged Git evidence once per settled batch; aborted/failed partial streams must not overwrite store state.
          if (batchSettled && batchScannedAt !== null && batchAcceptedByIdentity.size > 0) {
            const completedIdentities = [...batchAcceptedByIdentity]
              .filter(([, candidate]) => hasWorkspaceCleanupGitEvidence(candidate))
              .map(([identity]) => identity)
            mergeGitEvidence({
              revision: batchRevision,
              scannedAt: batchScannedAt,
              candidates: [...batchAcceptedByIdentity.values()],
              attemptedIdentities: completedIdentities
            })
          }
        }
        pump()
      })
    publish()
  }, [mergeGitEvidence, publish])

  // Layout effect: queue targets before first paint so unchecked rows open as "Checking", not "unknown".
  useLayoutEffect(() => {
    const wasEnabled = enabledRef.current
    const snapshotChanged = snapshotKeyRef.current !== snapshotKey
    enabledRef.current = enabled
    snapshotKeyRef.current = snapshotKey
    snapshotMetaRef.current = { scanRevision, scannedAt }

    const closing = wasEnabled && !enabled
    if (closing || snapshotChanged) {
      generationRef.current += 1
      catalogPassRef.current = undefined
      const activeScanId = activeScanIdRef.current
      if (activeScanId) {
        void cancelWorkspaceCleanupHostScan(activeScanId)
      }
      rowsRef.current.clear()
      if (closing) {
        evaluatedSnapshotKeyRef.current = null
      }
      // Closing keeps evidence for the exit animation; any snapshot change (even while closed) clears it.
      if (snapshotChanged) {
        evidenceRef.current.clear()
        attemptedIdentitiesRef.current = readPersistedAttemptedIdentities(scanRevision, scannedAt)
      }
      publishDirtyRef.current = true
      publish()
    } else if (enabled && !wasEnabled) {
      // Reopening replaces in-memory attempts with persisted completed ones so failed reads retry.
      attemptedIdentitiesRef.current = readPersistedAttemptedIdentities(scanRevision, scannedAt)
    }
    if (!enabled) {
      return
    }
    evaluatedSnapshotKeyRef.current = snapshotKey
    const rows = rowsRef.current
    const resolvedIdentities = new Set([
      ...attemptedIdentitiesRef.current,
      ...rows.pendingIdentities()
    ])
    for (const [identity, evidence] of evidenceRef.current) {
      if (hasWorkspaceCleanupGitEvidence(evidence)) {
        resolvedIdentities.add(identity)
      }
    }
    // Exclude queued/in-flight IDs before applying the cap or later IDs remain permanently skipped.
    const targets = buildQueuedWorkspaceCleanupGitEvidenceTargets(candidates, {
      resolvedWorktreeIds: rows.pendingWorktreeIds(),
      resolvedIdentities,
      maxTargets: Number.POSITIVE_INFINITY
    })
    if (targets.length === 0) {
      const needsSettlementPublish =
        !publishedSettledRef.current && evaluatedSnapshotKeyRef.current !== null && rows.isIdle
      if (needsSettlementPublish) {
        publishDirtyRef.current = true
        publish()
      }
      return
    }
    rows.enqueue(targets)
    publishDirtyRef.current = true
    pump()
  }, [candidates, enabled, pump, publish, scanRevision, scannedAt, snapshotKey])

  useEffect(
    () => () => {
      const activeScanId = activeScanIdRef.current
      if (activeScanId) {
        void cancelWorkspaceCleanupHostScan(activeScanId)
      }
    },
    []
  )

  return state
}
