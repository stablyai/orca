import type { Repo } from '../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import type { GitPushTarget, GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { AcceptedCheckoutGuard } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import type { WorktreeRemovalRepoOwner } from '../../../workspaces/removal/worktree-removal-repo-owner'
import type { VerifiedMergedBranchHead } from '../../../git/worktrees/worktree-operation-options'
import type { ResolvedWorktree } from './runtime-worktree-path-identity'
import type { BeforeCallerStop } from '../removal/reply-before-caller-stop'

export function worktreeRemovalTargetHost(
  target: RuntimeWorktreeRemovalTarget,
  requestedHost?: ExecutionHostId
): ExecutionHostId | undefined {
  return (
    requestedHost ??
    (target.owner?.kind === 'resolved'
      ? getRepoExecutionHostId(target.owner.repo)
      : target.registered?.hostId)
  )
}

export type RuntimeWorktreeRemovalTarget = {
  id: string
  repoId: string
  owner?: WorktreeRemovalRepoOwner
  path: string
  pushTarget?: GitPushTarget
  instanceId?: string
  registered?: ResolvedWorktree
  checkoutGuard?: AcceptedCheckoutGuard
}

/** Named options prevent interchangeable safety-waiver booleans from silently authorizing the wrong destructive delete. */
export type RemoveManagedWorktreeOptions = {
  force?: boolean
  deleteBranch?: boolean
  runHooks?: boolean
  /** Waives proof that every PTY stopped (#11960). Set by explicit Force Delete only. */
  allowUnverifiedPtyStop?: boolean
  /** Waives a FAILED archive hook (#19334). Never implied by `force`, never by `runHooks`. */
  allowFailedArchiveHook?: boolean
  hostId?: string
  /** Target already resolved on the same host before queuing or entering removal. */
  resolvedTarget?: RuntimeWorktreeRemovalTarget
  /** Reply with the finished delete's result; otherwise a background delete replies on acceptance. */
  waitForBackgroundRemoval?: boolean
  /** Archive marks the row after every refusal, before Git deletes the checkout; purge then keeps it. */
  archive?: { markArchived: (worktree: GitWorktreeInfo) => Promise<void> }
  /** Only unregister a freshly verified absent prunable checkout; keep if a directory reappeared. */
  requireMissingCheckout?: boolean
  /** Verified merged review head from automatic cleanup; branch deleted only if live ref matches. */
  verifiedMergedBranch?: VerifiedMergedBranchHead
  /** Unattended cleanup's idle proof, run just before PTY teardown; a throw keeps the checkout.
   * Skipped where Git prunes a missing checkout's stale registration before teardown, and by
   * failed-removal retries, which finish a deletion already started. */
  beforePtyStop?: () => Promise<void>
  /** Replies to a CLI caller inside the target before its terminal stops (replyBeforeCallerStop).
   * Runs after `beforePtyStop` on every path that stops terminals, retries included. */
  beforeCallerStop?: BeforeCallerStop
  /** Refuse non-force removal while live terminals or live structured agent sessions remain (#71855). */
  refuseLiveSessions?: boolean
  /** With beforeCallerStop, the caller's own terminal handle to exclude from live-session refusal. */
  callerTerminalHandle?: string
  /** With beforeCallerStop, the caller's own agent session address to exclude from live-session refusal. */
  callerSessionAddress?: string
}

export type RemovalPtyStopOptions = Pick<
  RemoveManagedWorktreeOptions,
  'allowUnverifiedPtyStop' | 'beforePtyStop' | 'beforeCallerStop'
>

export function localRemovalBranchPolicy(options: RemoveManagedWorktreeOptions) {
  return {
    isArchive: Boolean(options.archive),
    // Only unattended cleanup supplies the idle veto. Manual removals keep the full proof budget.
    backgroundBranchProof: Boolean(options.beforePtyStop && !options.archive),
    verifiedMergedBranch: options.archive ? undefined : options.verifiedMergedBranch
  }
}

export function getRuntimeWorktreeRemovalOptionsKey(
  options: Pick<
    RemoveManagedWorktreeOptions,
    | 'force'
    | 'runHooks'
    | 'allowUnverifiedPtyStop'
    | 'allowFailedArchiveHook'
    | 'deleteBranch'
    | 'archive'
    | 'requireMissingCheckout'
    | 'verifiedMergedBranch'
    | 'beforePtyStop'
    | 'beforeCallerStop'
    | 'refuseLiveSessions'
  >
): string {
  // Forced retries must not coalesce onto an attempt refusing unverified PTY stop.
  const ptyKey = options.allowUnverifiedPtyStop ? 'allow-unverified-pty' : 'require-pty-stop'
  // Archive-waiver retries must not inherit an in-flight attempt's hook refusal.
  const archiveKey = options.allowFailedArchiveHook ? 'allow-failed-archive' : 'require-archive'
  const hooksKey = options.runHooks ? 'run-hooks' : 'skip-hooks'
  const branchKey =
    options.deleteBranch === undefined
      ? 'legacy-branch'
      : options.deleteBranch
        ? 'delete-branch'
        : 'keep-branch'
  const missingKey = options.requireMissingCheckout ? ':require-missing' : ''
  const mergedKey = options.verifiedMergedBranch
    ? `:merged=${options.verifiedMergedBranch.branchName}@${options.verifiedMergedBranch.headOid}`
    : ''
  // A removal a terminal can still veto must not answer one that cannot.
  const vetoKey = options.beforePtyStop ? ':idle-veto' : ''
  // A removal that answers its caller early must not share a reply that never does, nor the reverse.
  const callerKey = options.beforeCallerStop ? ':reply-before-caller-stop' : ''
  // A live-session-refusing removal must not coalesce with an ordinary removal that stops sessions.
  const liveSessionsKey = options.refuseLiveSessions ? ':refuse-live-sessions' : ''
  const removalKey = `${options.force ? 'force' : 'normal'}:${hooksKey}:${ptyKey}:${archiveKey}:${branchKey}${missingKey}${mergedKey}${vetoKey}${callerKey}${liveSessionsKey}`
  // An archive keeps the metadata a plain delete purges; they must never share one reply.
  return options.archive ? `archive:${removalKey}` : removalKey
}

// Null host is host-unaware; unstamped legacy rows are adoptable, but either explicit host spelling must match exactly.
export function runtimeRepoMatchesExecutionHost(
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>,
  executionHostId?: ExecutionHostId | null
): boolean {
  if (executionHostId == null) {
    return true
  }
  if (repo.executionHostId == null && repo.connectionId == null) {
    return true
  }
  return getRepoExecutionHostId(repo) === executionHostId
}

/** Registration reads this machine's path; an SSH row at that path belongs to another machine. */
export function runtimeRepoIsRegistrationCandidate(
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>,
  executionHostId?: ExecutionHostId | null
): boolean {
  return runtimeRepoMatchesExecutionHost(repo, executionHostId) && !getRepoSshConnectionId(repo)
}

export function parseExactWorktreeIdSelector(
  selector: string
): RuntimeWorktreeRemovalTarget | null {
  const worktreeId = selector.startsWith('id:') ? selector.slice(3) : selector
  const parsed = splitWorktreeId(worktreeId)
  if (!parsed || !parsed.repoId || !parsed.worktreePath) {
    return null
  }
  return {
    id: worktreeId,
    repoId: parsed.repoId,
    path: parsed.worktreePath
  }
}

export function normalizeLocalBranchName(branchName: string | undefined): string {
  return branchName?.replace(/^refs\/heads\//, '') ?? ''
}

export function getExplicitWorktreeIdSelector(selector: string | undefined): string | null {
  if (!selector?.startsWith('id:')) {
    return null
  }
  const id = selector.slice(3)
  return id.length > 0 ? id : null
}

export function hasLocalGitOptions(gitOptions: { wslDistro?: string }): boolean {
  return Object.keys(gitOptions).length > 0
}

/** Reuse the initial listing only when zero async I/O or Git mutations ran before acceptance. */
export function canReusePrelistedWorktrees(
  registeredWorktrees: readonly GitWorktreeInfo[],
  registeredWorktree: GitWorktreeInfo,
  force: boolean,
  hasTaskFolderMembers: boolean
): boolean {
  return (
    registeredWorktrees.includes(registeredWorktree) &&
    registeredWorktree.prunable !== true &&
    !(force && process.platform === 'win32') &&
    !(!force && hasTaskFolderMembers)
  )
}
