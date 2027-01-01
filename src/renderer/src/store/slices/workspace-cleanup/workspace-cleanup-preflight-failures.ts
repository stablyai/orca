import type { ExecutionHostId } from '#shared/execution-host/execution-host'

import {
  type WorkspaceCleanupBlocker,
  type WorkspaceCleanupCandidate,
  type WorkspaceCleanupScanError,
  type WorkspaceCleanupUnverifiedRemovalConsent,
  shouldForceWorkspaceCleanupRemoval
} from '#shared/workspace-cleanup/workspace-cleanup'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { translate } from '@/i18n/i18n'
import type { WorkspaceCleanupFailure } from './workspace-cleanup-removal'

type PreflightFailureTarget = {
  worktreeId: string
  executionHostId: ExecutionHostId | null
  displayName: string
}

export function getWorkspaceCleanupMissingFailure(
  target: PreflightFailureTarget
): WorkspaceCleanupFailure {
  return {
    worktreeId: target.worktreeId,
    ...(target.executionHostId ? { executionHostId: target.executionHostId } : {}),
    displayName: target.displayName,
    reasonCode: 'workspace-missing',
    message: translate(
      'auto.store.slices.workspace.cleanup.9d6e531da6',
      'Workspace no longer exists.'
    )
  }
}

export function hasWorkspaceCleanupRiskEscalated(
  candidate: WorkspaceCleanupCandidate,
  approvedCandidate: WorkspaceCleanupCandidate
): boolean {
  return (
    isOtherCheckout(candidate, approvedCandidate) ||
    (shouldForceWorkspaceCleanupRemoval(candidate) &&
      !shouldForceWorkspaceCleanupRemoval(approvedCandidate)) ||
    (approvedCandidate.git.missingCheckout === true && candidate.git.missingCheckout !== true) ||
    hasNewConcreteRisk(candidate.blockers, approvedCandidate.blockers) ||
    Object.entries(candidate.git.blockersByRepo ?? {}).some(([repo, blockers]) =>
      hasNewConcreteRisk(blockers, approvedCandidate.git.blockersByRepo?.[repo])
    )
  )
}

/** Reuses the refusal that says to refresh, which also brings the new id. */
function isOtherCheckout(
  { checkoutId }: WorkspaceCleanupCandidate,
  approved: WorkspaceCleanupCandidate
): boolean {
  return !!checkoutId && !!approved.checkoutId && checkoutId !== approved.checkoutId
}

function hasNewConcreteRisk(
  blockers: readonly WorkspaceCleanupBlocker[],
  approved: readonly WorkspaceCleanupBlocker[] = []
): boolean {
  return WORKSPACE_CLEANUP_CONCRETE_RISK_BLOCKERS.some(
    (blocker) => blockers.includes(blocker) && !approved.includes(blocker)
  )
}

export function getWorkspaceCleanupAgentStartedFailure(
  target: PreflightFailureTarget,
  candidate: WorkspaceCleanupCandidate
): WorkspaceCleanupFailure {
  return {
    worktreeId: target.worktreeId,
    ...(target.executionHostId ? { executionHostId: target.executionHostId } : {}),
    displayName: candidate.displayName,
    ...(candidate.branch ? { branch: candidate.branch } : {}),
    reasonCode: 'agent-running',
    message: translate(
      'auto.store.slices.workspace.cleanup.agentStartedSinceConfirmation',
      'An agent is running in this workspace. Delete it again to review stopping the agent.'
    )
  }
}

export function hasValidWorkspaceCleanupUnverifiedConsent(
  candidateIdentity: string,
  consent: WorkspaceCleanupUnverifiedRemovalConsent | undefined,
  getConsentAttemptId: ((identity: string) => string | undefined) | undefined
): boolean {
  return Boolean(
    consent &&
    consent.identity === candidateIdentity &&
    getConsentAttemptId?.(consent.identity) === consent.attemptId
  )
}

export function getWorkspaceCleanupRepoScanFailure(
  target: PreflightFailureTarget,
  errors: readonly WorkspaceCleanupScanError[]
): WorkspaceCleanupFailure | null {
  const error = errors.find(
    (entry) =>
      entry.repoId === getRepoIdFromWorktreeId(target.worktreeId) &&
      (!entry.executionHostId ||
        target.executionHostId === null ||
        entry.executionHostId === target.executionHostId)
  )
  if (!error) {
    return null
  }
  return {
    worktreeId: target.worktreeId,
    ...(target.executionHostId ? { executionHostId: target.executionHostId } : {}),
    displayName: target.displayName,
    reasonCode: 'git-status-unavailable',
    message: error.executionHostId
      ? translate(
          'auto.store.slices.workspace.cleanup.gitStatusUnavailable',
          "Orca couldn't check this workspace's git status. Try again, or delete it from its host-specific sidebar or project list."
        )
      : translate(
          'auto.store.slices.workspace.cleanup.gitStatusUnavailableOlderPeer',
          "Orca couldn't match this git-status failure to a host. Update the older connected peer, or delete the workspace from its host-specific sidebar or project list."
        ),
    canDeleteAnyway: true
  }
}

export function getWorkspaceCleanupGitUnavailableFailure(
  target: PreflightFailureTarget,
  candidate: WorkspaceCleanupCandidate
): WorkspaceCleanupFailure {
  return {
    worktreeId: target.worktreeId,
    ...(target.executionHostId ? { executionHostId: target.executionHostId } : {}),
    displayName: candidate.displayName,
    ...(candidate.branch ? { branch: candidate.branch } : {}),
    reasonCode: 'git-status-unavailable',
    message: translate(
      'auto.store.slices.workspace.cleanup.gitStatusUnavailable',
      "Orca couldn't check this workspace's git status. Try again, or delete it from its host-specific sidebar or project list."
    ),
    canDeleteAnyway: true
  }
}

function getWorkspaceCleanupBlockerReasonCode(
  blockers: readonly WorkspaceCleanupCandidate['blockers'][number][]
): WorkspaceCleanupFailure['reasonCode'] {
  if (blockers.includes('locked-by-git')) {
    return 'locked-by-git'
  }
  if (blockers.includes('live-agent')) {
    return 'agent-running'
  }
  if (blockers.includes('dirty-files')) {
    return 'uncommitted-changes'
  }
  if (blockers.includes('git-status-error')) {
    return 'git-status-unavailable'
  }
  return 'removal-failed'
}

export function getWorkspaceCleanupBlockedFailure(
  target: PreflightFailureTarget,
  candidate: WorkspaceCleanupCandidate
): WorkspaceCleanupFailure {
  const reasonCode = getWorkspaceCleanupBlockerReasonCode(candidate.blockers)
  const message =
    reasonCode === 'locked-by-git'
      ? translate('workspaceCleanup.removal.toast.reason.lockedByGit', 'Locked by Git')
      : candidate.blockers.join(', ') || 'Workspace needs another look before removal.'
  return getWorkspaceCleanupPreflightFailure(target, candidate, message, reasonCode)
}

export function getWorkspaceCleanupPreflightFailure(
  target: PreflightFailureTarget,
  candidate: WorkspaceCleanupCandidate,
  message: string,
  reasonCode?: WorkspaceCleanupFailure['reasonCode']
): WorkspaceCleanupFailure {
  return {
    worktreeId: target.worktreeId,
    ...(target.executionHostId ? { executionHostId: target.executionHostId } : {}),
    displayName: candidate.displayName,
    ...(candidate.branch ? { branch: candidate.branch } : {}),
    ...(reasonCode ? { reasonCode } : {}),
    message
  }
}

// Unlike unknown-base and git-status-error, these facts prove known work or bot holds are at risk.
const WORKSPACE_CLEANUP_CONCRETE_RISK_BLOCKERS = [
  'dirty-files',
  'ignored-files',
  'dirty-editor-buffer',
  'unpushed-commits',
  'bot-work-active',
  'bot-workspace-shared',
  'bot-storage-unverified'
] as const
