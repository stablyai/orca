/** Carry confirmed (worktreeId, executionHostId) through cleanup; IDs repeat across hosts. Refuse ambiguous/hostless/missing refreshed owners rather than risk deleting another host’s uncommitted work (STA-4343). */
import type { AppState } from '../../types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  canQueueWorkspaceCleanupCandidate,
  needsWorkspaceCleanupRemovalApproval,
  WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT,
  type WorkspaceCleanupCandidate,
  type WorkspaceCleanupScanError,
  type WorkspaceCleanupUnverifiedRemovalConsent
} from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import {
  getWorkspaceCleanupCandidateIdentity,
  getWorkspaceCleanupHostIdentity,
  resolveWorkspaceCleanupRemovalHostId
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { getWorktreeOperationOwnerHostIds } from '@/lib/workspace/ownership/worktree-operation-route'
import { translate } from '@/i18n/i18n'
import type { WorkspaceCleanupFailure } from './workspace-cleanup-removal'
import {
  getWorkspaceCleanupGitUnavailableFailure,
  getWorkspaceCleanupMissingFailure,
  getWorkspaceCleanupRepoScanFailure,
  hasValidWorkspaceCleanupUnverifiedConsent,
  getWorkspaceCleanupRiskEscalationMessage
} from './workspace-cleanup-preflight-failures'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { scanWorkspaceCleanupHosts } from './workspace-cleanup-host-scan'
import type { WorktreeRegistrationRemovalProof } from '../worktrees/teardown/worktree-registration-removal-proof'

/** Distinct from every ExecutionHostId, so a hostless row cannot alias one. */
const UNQUALIFIED_HOST_BUCKET = Symbol('unqualified-cleanup-host')

export type WorkspaceCleanupRemovalTarget = {
  kind: 'target'
  worktreeId: string
  /** Confirmed owner; null only for legacy internal callers without confirmation candidates. */
  executionHostId: ExecutionHostId | null
  displayName: string
  approvedCandidate?: WorkspaceCleanupCandidate
}

export type WorkspaceCleanupUnresolvedTarget = {
  kind: 'unresolved'
  failure: WorkspaceCleanupFailure
}

export type WorkspaceCleanupRemovalTargetResolution =
  | WorkspaceCleanupRemovalTarget
  | WorkspaceCleanupUnresolvedTarget

export type WorkspaceCleanupPreflightResult =
  | {
      ok: true
      target: WorkspaceCleanupRemovalTarget
      candidate: WorkspaceCleanupCandidate
      sameIdSurvivingHostId?: ExecutionHostId
      registrationRemovalProof?: WorktreeRegistrationRemovalProof
    }
  | { ok: false; failure: WorkspaceCleanupFailure }

function ambiguousHostFailure(
  worktreeId: string,
  displayName: string
): WorkspaceCleanupUnresolvedTarget {
  return {
    kind: 'unresolved',
    failure: {
      worktreeId,
      displayName,
      message: translate(
        'auto.store.slices.workspace.cleanup.hostUnresolved',
        'Orca cannot tell which host owns this workspace. Refresh projects and review it again.'
      )
    }
  }
}

export function resolveWorkspaceCleanupRemovalTargets(
  worktreeIds: readonly string[],
  state: Pick<AppState, 'worktreesByRepo' | 'detectedWorktreesByRepo'>,
  options: { approvedCandidates?: readonly WorkspaceCleanupCandidate[] } = {}
): WorkspaceCleanupRemovalTargetResolution[] {
  const requestedCountByWorktreeId = new Map<string, number>()
  for (const worktreeId of worktreeIds) {
    requestedCountByWorktreeId.set(
      worktreeId,
      (requestedCountByWorktreeId.get(worktreeId) ?? 0) + 1
    )
  }
  const approvedByWorktreeId = new Map<string, WorkspaceCleanupCandidate[]>()
  for (const candidate of options.approvedCandidates ?? []) {
    const approved = approvedByWorktreeId.get(candidate.worktreeId) ?? []
    approved.push(candidate)
    approvedByWorktreeId.set(candidate.worktreeId, approved)
  }

  const approvedCursorByWorktreeId = new Map<string, number>()
  return worktreeIds.map((worktreeId) => {
    const approved = approvedByWorktreeId.get(worktreeId) ?? []
    const cursor = approvedCursorByWorktreeId.get(worktreeId) ?? 0
    approvedCursorByWorktreeId.set(worktreeId, cursor + 1)
    const requestedEveryApprovedRow = requestedCountByWorktreeId.get(worktreeId) === approved.length
    const confirmedCandidate = approved.length > 1 ? approved[cursor] : approved[0]
    const displayName = confirmedCandidate?.displayName ?? approved[0]?.displayName ?? worktreeId
    // Two confirmed hosts need two ID occurrences. Use strict owner buckets: display identity maps hostless to local and would hide destructive ambiguity.
    if (
      !requestedEveryApprovedRow &&
      new Set(
        approved.map(
          (candidate) => resolveWorkspaceCleanupRemovalHostId(candidate) ?? UNQUALIFIED_HOST_BUCKET
        )
      ).size > 1
    ) {
      return ambiguousHostFailure(worktreeId, displayName)
    }
    const confirmedHostId = confirmedCandidate
      ? resolveWorkspaceCleanupRemovalHostId(confirmedCandidate)
      : null
    if (confirmedCandidate && confirmedHostId) {
      return {
        kind: 'target',
        worktreeId,
        executionHostId: confirmedHostId,
        displayName,
        approvedCandidate: confirmedCandidate
      }
    }
    // A displayed row without host evidence cannot prove where the user
    // intended to delete, even if the current catalog happens to list one owner.
    if (confirmedCandidate) {
      return ambiguousHostFailure(worktreeId, displayName)
    }
    // Legacy internal callers without confirmation may proceed only with one known owner.
    const ownerHostIds = getWorktreeOperationOwnerHostIds(state, worktreeId)
    if (ownerHostIds.length > 1) {
      return ambiguousHostFailure(worktreeId, displayName)
    }
    return {
      kind: 'target',
      worktreeId,
      executionHostId: ownerHostIds[0] ?? null,
      displayName,
      ...(confirmedCandidate ? { approvedCandidate: confirmedCandidate } : {})
    }
  })
}

export async function preflightWorkspaceCleanupCandidates(
  targets: readonly WorkspaceCleanupRemovalTarget[],
  getState: () => AppState,
  enrich: (
    candidates: readonly WorkspaceCleanupCandidate[],
    state: AppState
  ) => Promise<WorkspaceCleanupCandidate[]>,
  options: {
    unverifiedRemovalConsent?: WorkspaceCleanupUnverifiedRemovalConsent
    getConsentAttemptId?: (identity: string) => string | undefined
  } = {}
): Promise<WorkspaceCleanupPreflightResult[]> {
  // Batch scans avoid per-row git/activity reads; chunk below main’s target truncation limit.
  const candidatesByIdentity = new Map<string, WorkspaceCleanupCandidate>()
  const identitiesByWorktreeId = new Map<string, Set<string>>()
  const scanErrors: WorkspaceCleanupScanError[] = []
  const registrationProofs = new Map<string, WorktreeRegistrationRemovalProof>()
  const worktreeIds = targets.map((target) => target.worktreeId)
  for (let start = 0; start < worktreeIds.length; start += WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT) {
    const chunk = worktreeIds.slice(start, start + WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT)
    const scan = await scanWorkspaceCleanupHosts(
      { worktreeIds: [...chunk], scanId: createBrowserUuid(), refreshActivity: true },
      getState(),
      undefined,
      (candidate, proof) =>
        registrationProofs.set(getWorkspaceCleanupCandidateIdentity(candidate), proof)
    )
    const enriched = await enrich(scan.candidates, getState())
    scanErrors.push(...scan.errors)
    for (const candidate of enriched) {
      const identity = getWorkspaceCleanupCandidateIdentity(candidate)
      candidatesByIdentity.set(identity, candidate)
      const identities = identitiesByWorktreeId.get(candidate.worktreeId) ?? new Set<string>()
      identities.add(identity)
      identitiesByWorktreeId.set(candidate.worktreeId, identities)
    }
  }
  return targets.map((target) => {
    const result = evaluateWorkspaceCleanupPreflight(
      target,
      candidatesByIdentity,
      identitiesByWorktreeId,
      scanErrors,
      options
    )
    if (result.ok) {
      const identity = getWorkspaceCleanupCandidateIdentity(result.candidate)
      result.registrationRemovalProof = registrationProofs.get(identity)
    }
    return result
  })
}

function resolvePreflightCandidate(
  target: WorkspaceCleanupRemovalTarget,
  candidatesByIdentity: ReadonlyMap<string, WorkspaceCleanupCandidate>,
  identitiesByWorktreeId: ReadonlyMap<string, ReadonlySet<string>>
): { ok: true; candidate: WorkspaceCleanupCandidate | undefined } | { ok: false } {
  const identities = identitiesByWorktreeId.get(target.worktreeId)
  if (target.executionHostId) {
    // Why: the refreshed row must be the SAME host's row. Another host's
    // evidence would decide force/blockers for a workspace it does not own.
    return {
      ok: true,
      candidate: candidatesByIdentity.get(
        getWorkspaceCleanupHostIdentity(target.executionHostId, target.worktreeId)
      )
    }
  }
  // An unqualified target can only proceed while the rescan agrees there is one owner.
  if ((identities?.size ?? 0) > 1) {
    return { ok: false }
  }
  const identity = identities?.values().next().value
  return {
    ok: true,
    candidate: identity ? candidatesByIdentity.get(identity) : undefined
  }
}

export function evaluateWorkspaceCleanupPreflight(
  target: WorkspaceCleanupRemovalTarget,
  candidatesByIdentity: ReadonlyMap<string, WorkspaceCleanupCandidate>,
  identitiesByWorktreeId: ReadonlyMap<string, ReadonlySet<string>>,
  scanErrors: readonly WorkspaceCleanupScanError[] = [],
  options: {
    unverifiedRemovalConsent?: WorkspaceCleanupUnverifiedRemovalConsent
    getConsentAttemptId?: (identity: string) => string | undefined
  } = {}
): WorkspaceCleanupPreflightResult {
  const { approvedCandidate } = target
  const resolved = resolvePreflightCandidate(target, candidatesByIdentity, identitiesByWorktreeId)
  if (!resolved.ok) {
    return {
      ok: false,
      failure: ambiguousHostFailure(target.worktreeId, target.displayName).failure
    }
  }
  const repoScanFailure = getWorkspaceCleanupRepoScanFailure(target, scanErrors)
  const consentReference = resolved.candidate ?? approvedCandidate
  const hasUnverifiedRemovalConsent = hasValidWorkspaceCleanupUnverifiedConsent(
    consentReference ? getWorkspaceCleanupCandidateIdentity(consentReference) : '',
    options.unverifiedRemovalConsent,
    options.getConsentAttemptId
  )
  if (repoScanFailure && !hasUnverifiedRemovalConsent) {
    return { ok: false, failure: repoScanFailure }
  }
  const candidate =
    resolved.candidate ??
    (repoScanFailure && hasUnverifiedRemovalConsent ? approvedCandidate : undefined)
  if (!candidate) {
    return { ok: false, failure: getWorkspaceCleanupMissingFailure(target) }
  }
  const failure = (message: string): WorkspaceCleanupPreflightResult => ({
    ok: false,
    failure: {
      worktreeId: target.worktreeId,
      ...(target.executionHostId ? { executionHostId: target.executionHostId } : {}),
      displayName: candidate.displayName,
      message
    }
  })
  if (!canQueueWorkspaceCleanupCandidate(candidate)) {
    return failure(
      candidate.blockers.length
        ? candidate.blockers.join(', ')
        : 'Workspace needs another look before removal.'
    )
  }
  const candidateIdentity = getWorkspaceCleanupCandidateIdentity(candidate)
  if (
    approvedCandidate &&
    candidateIdentity !== getWorkspaceCleanupCandidateIdentity(approvedCandidate)
  ) {
    return { ok: false, failure: getWorkspaceCleanupMissingFailure(target) }
  }
  const escalation =
    approvedCandidate && getWorkspaceCleanupRiskEscalationMessage(candidate, approvedCandidate)
  if (approvedCandidate?.git.checkoutMissing && !candidate.git.checkoutMissing && escalation) {
    return failure(escalation)
  }
  if (candidate.blockers.includes('git-status-error') && !hasUnverifiedRemovalConsent) {
    return {
      ok: false,
      failure: getWorkspaceCleanupGitUnavailableFailure(target, candidate)
    }
  }
  if (!approvedCandidate && needsWorkspaceCleanupRemovalApproval(candidate)) {
    return failure(
      translate(
        'auto.store.slices.workspace.cleanup.forceNeedsApproval',
        'Review and confirm this workspace before force deleting it.'
      )
    )
  }
  if (escalation) {
    return failure(escalation)
  }
  const sameIdSurvivingHostId = [...(identitiesByWorktreeId.get(target.worktreeId) ?? [])]
    .filter((identity) => identity !== candidateIdentity)
    .map((identity) => candidatesByIdentity.get(identity))
    .map((otherCandidate) =>
      otherCandidate ? resolveWorkspaceCleanupRemovalHostId(otherCandidate) : null
    )
    .find((hostId) => hostId !== null)
  return {
    ok: true,
    target,
    candidate,
    ...(sameIdSurvivingHostId ? { sameIdSurvivingHostId } : {})
  }
}
