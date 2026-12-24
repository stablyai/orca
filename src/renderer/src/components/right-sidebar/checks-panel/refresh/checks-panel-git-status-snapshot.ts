import type {
  GitStatusEntry,
  GitUpstreamStatus
} from '../../../../../../shared/git/status/git-status-types'
import { preserveVerifiedDivergenceFields } from '../../../../../../shared/git/remotes/git-upstream-status'
import type { GitPushTarget } from '../../../../../../shared/worktree/types'

export type ChecksPanelGitStatusContextInput = {
  repoId: string | null | undefined
  worktreeId: string | null | undefined
  worktreePath: string | null | undefined
  branch: string
  linkedGitHubPR?: number | null
  linkedGitLabMR?: number | null
  linkedBitbucketPR?: number | null
  linkedAzureDevOpsPR?: number | null
  linkedGiteaPR?: number | null
  runtimeEnvironmentId: string | null
  repoConnectionId: string | null
  pushTarget: GitPushTarget | null | undefined
  // Separate local host/WSL distro contexts; SSH/runtime scopes already use host IDs.
  localExecutionScope?: string | null
}

export type ChecksPanelGitStatusSnapshot = {
  contextKey: string
  hasUncommittedChanges: boolean
  remoteStatus: GitUpstreamStatus | undefined
  gitIdentity?: {
    head?: string
    branch?: string | null
  }
}

export type ChecksPanelGitStatusInputs = {
  hasUncommittedChanges: boolean | undefined
  remoteStatus: GitUpstreamStatus | undefined
}

export type ChecksPanelRefreshGitIdentitySnapshot =
  | {
      kind: 'missing'
    }
  | {
      kind: 'same'
    }
  | {
      kind: 'changed'
      head?: string
      branch: string | null
    }
// Fingerprint HEAD/dirty/upstream/base/execution-host so a stale snapshot can't keep an enabled Create open when any of them move.
export function buildChecksPanelEligibilityGitFingerprint(input: {
  headOid: string | null
  hasUncommittedChanges: boolean | undefined
  hasUpstream: boolean | undefined
  ahead: number | undefined
  behind: number | undefined
  base: string | null
  runtimeEnvironmentId: string | null
  repoConnectionId: string | null
  localExecutionScope: string | null
}): string {
  return JSON.stringify({
    headOid: input.headOid ?? null,
    hasUncommittedChanges: input.hasUncommittedChanges ?? null,
    hasUpstream: input.hasUpstream ?? null,
    ahead: input.ahead ?? null,
    behind: input.behind ?? null,
    base: input.base ?? null,
    runtimeEnvironmentId: input.runtimeEnvironmentId ?? null,
    repoConnectionId: input.repoConnectionId ?? null,
    localExecutionScope: input.localExecutionScope ?? null
  })
}

export function buildChecksPanelGitStatusContextKey(
  input: ChecksPanelGitStatusContextInput
): string {
  return JSON.stringify({
    repoId: input.repoId ?? '',
    worktreeId: input.worktreeId ?? '',
    worktreePath: input.worktreePath ?? '',
    branch: input.branch,
    // Link/unlink must stale pending PR refreshes even when repo and branch stay unchanged.
    linkedGitHubPR: input.linkedGitHubPR ?? null,
    linkedGitLabMR: input.linkedGitLabMR ?? null,
    linkedBitbucketPR: input.linkedBitbucketPR ?? null,
    linkedAzureDevOpsPR: input.linkedAzureDevOpsPR ?? null,
    linkedGiteaPR: input.linkedGiteaPR ?? null,
    runtimeEnvironmentId: input.runtimeEnvironmentId ?? '',
    repoConnectionId: input.repoConnectionId ?? '',
    localExecutionScope: input.localExecutionScope ?? null,
    pushTarget: input.pushTarget
      ? {
          remoteName: input.pushTarget.remoteName,
          branchName: input.pushTarget.branchName,
          remoteUrl: input.pushTarget.remoteUrl ?? null,
          remoteCreated: input.pushTarget.remoteCreated ?? false
        }
      : null
  })
}

/** Two context keys from `buildChecksPanelGitStatusContextKey` that differ only in push target. */
export function isChecksPanelPushTargetOnlyContextChange(
  previousContextKey: string,
  nextContextKey: string
): boolean {
  if (previousContextKey === nextContextKey) {
    return false
  }
  const withoutPushTarget = (contextKey: string): string => {
    const parsed: unknown = JSON.parse(contextKey)
    return parsed !== null && typeof parsed === 'object'
      ? JSON.stringify(Object.entries(parsed).filter(([field]) => field !== 'pushTarget'))
      : contextKey
  }
  return withoutPushTarget(previousContextKey) === withoutPushTarget(nextContextKey)
}

export function shouldPollChecksPanelRuntimeSshStatus(input: {
  isPanelVisible: boolean
  runtimeEnvironmentId: string | null
  repoConnectionId: string | null
}): boolean {
  return (
    input.isPanelVisible && input.runtimeEnvironmentId !== null && input.repoConnectionId !== null
  )
}

export function shouldCommitChecksPanelGitStatusSnapshot(
  currentContextKey: string,
  requestContextKey: string
): boolean {
  return currentContextKey === requestContextKey
}

export function shouldCoalesceChecksPanelGitStatusSnapshotRefresh(
  inFlightContextKey: string | null,
  requestContextKey: string
): boolean {
  return inFlightContextKey === requestContextKey
}

export function shouldClearChecksPanelGitStatusSnapshot(
  snapshot: ChecksPanelGitStatusSnapshot | null,
  contextKey: string
): boolean {
  return snapshot?.contextKey !== contextKey
}

export function readChecksPanelGitStatusSnapshot(
  snapshot: ChecksPanelGitStatusSnapshot | null,
  contextKey: string
): ChecksPanelGitStatusInputs {
  if (!snapshot || snapshot.contextKey !== contextKey) {
    return {
      hasUncommittedChanges: undefined,
      remoteStatus: undefined
    }
  }

  return {
    hasUncommittedChanges: snapshot.hasUncommittedChanges,
    remoteStatus: snapshot.remoteStatus
  }
}

export function readChecksPanelPublishActionGitStatus(input: {
  snapshot: ChecksPanelGitStatusSnapshot | null
  contextKey: string
  fallbackEntries: GitStatusEntry[] | undefined
  fallbackRemoteStatus: GitUpstreamStatus | undefined
}): ChecksPanelGitStatusInputs {
  const snapshotInputs = readChecksPanelGitStatusSnapshot(input.snapshot, input.contextKey)
  if (snapshotInputs.hasUncommittedChanges !== undefined || !input.fallbackRemoteStatus) {
    return snapshotInputs
  }

  return {
    hasUncommittedChanges: (input.fallbackEntries?.length ?? 0) > 0,
    remoteStatus: input.fallbackRemoteStatus
  }
}

function canonicalBranchIdentity(branch: string | null | undefined): string {
  return (branch ?? '').replace(/^refs\/heads\//, '').trim()
}

export function readChecksPanelRefreshGitIdentitySnapshot(input: {
  snapshot: ChecksPanelGitStatusSnapshot | null
  contextKey: string
  currentBranch: string
}): ChecksPanelRefreshGitIdentitySnapshot {
  if (
    !input.snapshot ||
    input.snapshot.contextKey !== input.contextKey ||
    !input.snapshot.gitIdentity ||
    input.snapshot.gitIdentity.branch === undefined
  ) {
    return { kind: 'missing' }
  }

  if (
    canonicalBranchIdentity(input.snapshot.gitIdentity.branch) ===
    canonicalBranchIdentity(input.currentBranch)
  ) {
    return { kind: 'same' }
  }

  return {
    kind: 'changed',
    head: input.snapshot.gitIdentity.head,
    branch: input.snapshot.gitIdentity.branch
  }
}

export function hasChecksPanelGitStatusBranchChanged(input: {
  observedBranch: string | null | undefined
  currentBranch: string
}): boolean {
  return (
    canonicalBranchIdentity(input.observedBranch) !== canonicalBranchIdentity(input.currentBranch)
  )
}

export function buildNextChecksPanelGitStatusSnapshot(
  prev: ChecksPanelGitStatusSnapshot | null,
  contextKey: string,
  status: { entries: GitStatusEntry[]; head?: string; branch?: string | null },
  storeRemoteStatus: GitUpstreamStatus | undefined,
  nextRemoteStatus: GitUpstreamStatus
): ChecksPanelGitStatusSnapshot {
  // Check the global store first so a Sync stop or rebase verdict reaches Checks even if an earlier fast snapshot had none.
  const withStore = preserveVerifiedDivergenceFields(storeRemoteStatus, nextRemoteStatus)
  const remoteStatus = preserveVerifiedDivergenceFields(
    prev?.contextKey === contextKey ? prev.remoteStatus : undefined,
    withStore
  )
  return {
    contextKey,
    hasUncommittedChanges: status.entries.length > 0,
    remoteStatus,
    gitIdentity: { head: status.head, branch: status.branch ?? (status.head ? null : undefined) }
  }
}
