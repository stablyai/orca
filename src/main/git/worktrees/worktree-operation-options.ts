import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import { GIT_READ_TIMEOUT_MS } from '#shared/git/commands/git-command-timeout'
import type {
  LocalBaseRefRefreshResult,
  LocalBaseRefUpdateSuggestion
} from '#shared/worktree/base-refs/base-ref-drift-types'
import { readGitCommandFailureText } from '#shared/git/commands/git-command-failure-text'
import type { GitAdmissionTier } from '#shared/rpc-contract/source-control/git-admission-tier-params'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import type { WorktreeCheckoutProgressListener } from './creation/worktree-checkout-progress'

export type AddWorktreeResult = {
  localBaseRefRefresh?: LocalBaseRefRefreshResult
  localBaseRefUpdateSuggestion?: LocalBaseRefUpdateSuggestion
  upstreamWarning?: string
  /** The files are checked out, but a Git hook failed. */
  checkoutHookWarning?: string
}

export type SparseWorktreeCreateError = Error & {
  cleanupFailed?: boolean
}

export type GitWorktreeExecOptions = {
  /** Original macOS folder for markerless cleanup of a resumed worktree removal. */
  checkoutRootId?: string
  wslDistro?: string
  signal?: AbortSignal
  timeout?: number
  backgroundBranchProof?: boolean
  includeCreatePreparations?: boolean
  admissionTier?: GitAdmissionTier
  spawnOnWorkerThread?: boolean
  /** Lists without waking anything: `git worktree list` looks into every linked folder, which boots a stopped WSL distro. */
  keepDistrosStopped?: boolean
  canStart?: () => boolean
  observeChildTermination?: (terminated: Promise<void>, writes: boolean) => void
}

export type WorktreeRemovalPreflightOptions = GitWorktreeExecOptions & {
  ignoredUntrackedPaths?: readonly string[]
  discardSubmoduleWork?: boolean
  /** Refuse only over what the delete confirm counts: Git's submodule ignore settings apply. */
  onlyShownChanges?: boolean
  /** With `onlyShownChanges`: status rows that do not refuse. */
  toleratedRows?: ReadonlySet<string>
}

/** Exact base ref and commit the create's availability probe verified for `baseBranch`. */
export type VerifiedWorktreeBase = {
  baseBranch: string
  effectiveBase: string
  effectiveBaseOid: string
}

export type AddWorktreeOptions = GitWorktreeExecOptions & {
  checkoutExistingBranch?: boolean
  /** Isolate hooks for an incoming no-checkout workspace. */
  noCheckoutGitConfig?: readonly string[]
  /** Recheck the directory reserved by an archive restore before Git writes or rolls it back. */
  verifyCheckoutRoot?: () => Promise<void>
  /** The caller saw the target path absent and claimed it, so a checkout found there after a timeout is its own. */
  pathProvenAbsent?: boolean
  /** Require a remote-tracking start point; set its upstream after creation when Git permits it. */
  trackRemoteBranch?: boolean
  /** Progress of the checkout `git worktree add` performs; never called for `--no-checkout`. */
  onCheckoutProgress?: WorktreeCheckoutProgressListener
  suggestLocalBaseRefUpdate?: boolean
  remoteTrackingBase?: {
    base: string
    branch: string
    ref: string
  }
  /** Reused instead of re-probing when it was verified for the same base and no tracking base applies. */
  verifiedBase?: VerifiedWorktreeBase
}

export type VerifiedMergedBranchHead = {
  /** Short local branch name (without `refs/heads/`) whose hosted review was verified merged. */
  branchName: string
  /** Exact full commit OID proven contained in the merged review; deleted only if live ref still matches. */
  headOid: string
}

export type RemoveWorktreeOptions = GitWorktreeExecOptions & {
  deleteBranch?: boolean
  forceBranchDelete?: boolean
  /** Opt-in from verified automatic cleanup for squash/rebase-merged reviews; compare-and-delete still verifies live OID. */
  verifiedMergedBranch?: VerifiedMergedBranchHead
  knownRemovedWorktree?: Pick<GitWorktreeInfo, 'branch' | 'head' | 'locked' | 'lockReason'> | null
  /** Stops only `git worktree remove`; a killed branch cleanup could strand a ref lock. */
  checkoutDeleteSignal?: AbortSignal
  savedDetachedBranch?: RemoveWorktreeResult['preservedBranch']
  onDetachedCleanupError?: (result: RemoveWorktreeResult) => Promise<void>
  /** Runs inside the acquired deletion slot, immediately before the checkout is deleted. */
  beforeCheckoutDelete?: () => Promise<void>
  emptyCheckoutBranch?: string
  expectedMarker?: string
  forbidAnyMarker?: boolean
}

// Bound stalled checkouts; this default also sets the floor for ORCA_WORKTREE_ADD_TIMEOUT_MS.
const WORKTREE_ADD_TIMEOUT_MS = 180_000
// Allow slow content filters while bounding overrides to 30 minutes.
const WORKTREE_ADD_TIMEOUT_MAX_MS = 30 * 60_000
export const WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS = 30_000
export const WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS = 30_000
// A wedged shared scan would otherwise stall every later listing.
export const WORKTREE_LIST_TIMEOUT_MS = 30_000

export const WORKTREE_CREATE_PREPARATION_TTL_MS = 5 * 60_000
const WORKTREE_PREPARATION_OVERHEAD_BUDGET_MS = 5 * 60_000

/** A discard waits for its removal, which runs under the checkout budget, plus the ownership checks before it. */
export function preparedCheckoutDiscardWaitMs(): number {
  return resolveWorktreeAddTimeoutMs() + WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS
}

export function preparationWorkBudget(options: GitWorktreeExecOptions, refresh: boolean): number {
  const checkout = resolveWorktreeAddTimeoutMs()
  const read = options.timeout ?? GIT_READ_TIMEOUT_MS
  // Include old-Git registration and direct-WSL read fallbacks, each with its own child budget.
  return (
    WORKTREE_PREPARATION_OVERHEAD_BUDGET_MS +
    (refresh ? 9 * (options.timeout ?? checkout) : 6 * read + 7 * checkout)
  )
}

/** Clamp ORCA_WORKTREE_ADD_TIMEOUT_MS; warn for nonblank rejected/clamped values, not fractional truncation. */
export function resolveWorktreeAddTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.ORCA_WORKTREE_ADD_TIMEOUT_MS?.trim()
  const requested = Math.floor(Number(raw))
  // Guard against values entered in seconds rather than milliseconds.
  const resolved = Number.isNaN(requested)
    ? WORKTREE_ADD_TIMEOUT_MS
    : Math.min(Math.max(requested, WORKTREE_ADD_TIMEOUT_MS), WORKTREE_ADD_TIMEOUT_MAX_MS)
  // NaN compares unequal, so malformed nonblank values also warn.
  if (raw && resolved !== requested) {
    const problem = Number.isNaN(requested)
      ? 'is not a number'
      : `is outside [${WORKTREE_ADD_TIMEOUT_MS}, ${WORKTREE_ADD_TIMEOUT_MAX_MS}]ms`
    console.warn(
      `[git/worktree] ORCA_WORKTREE_ADD_TIMEOUT_MS="${raw}" ${problem}; using ${resolved}ms`
    )
  }
  return resolved
}

export function worktreeAddTimeoutMessage(timeoutMs: number): string {
  const stopped = `Creating the worktree took longer than ${Math.round(timeoutMs / 1000)} seconds, so Orca stopped Git.`
  if (timeoutMs >= WORKTREE_ADD_TIMEOUT_MAX_MS) {
    return stopped
  }
  return `${stopped} To allow more time, set ORCA_WORKTREE_ADD_TIMEOUT_MS (milliseconds, up to ${WORKTREE_ADD_TIMEOUT_MAX_MS}) in the environment that starts Orca on the machine running Git (the remote host for SSH or \`orca serve\` workspaces), then restart Orca there.`
}

export type GitExecOptionsForWorktree = {
  cwd: string
  wslDistro?: string
  signal?: AbortSignal
  timeout?: number
  admissionTier?: GitAdmissionTier
  spawnOnWorkerThread?: boolean
  canStart?: () => boolean
  observeChildTermination?: (terminated: Promise<void>, writes: boolean) => void
}

export function gitExecOptions(
  cwd: string,
  options: GitWorktreeExecOptions = {}
): GitExecOptionsForWorktree {
  return {
    cwd,
    ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.timeout ? { timeout: options.timeout } : {}),
    ...(options.admissionTier ? { admissionTier: options.admissionTier } : {}),
    ...(options.spawnOnWorkerThread ? { spawnOnWorkerThread: true } : {}),
    ...(options.canStart ? { canStart: options.canStart } : {}),
    ...(options.observeChildTermination
      ? { observeChildTermination: options.observeChildTermination }
      : {})
  }
}

export function getErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code)
    : undefined
}

export function isNotGitRepositoryError(error: unknown): boolean {
  return /not a git repository/i.test(readGitCommandFailureText(error))
}

export function normalizeLocalBranchRef(branch: string): string {
  return branch.replace(/^refs\/heads\//, '')
}
