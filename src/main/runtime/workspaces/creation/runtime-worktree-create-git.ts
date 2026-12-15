import { getStoredRepoExecutionHostId } from '../../../workspaces/execution-host/repo-execution-host'
import type { BranchPrefixStrategy } from '../../../../shared/ui-chrome/ui-chrome-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getPRForBranch } from '../../../github/client/lookup/get-pr-for-branch'
import type { GitAdmissionTier } from '../../../../shared/rpc-contract/source-control/git-admission-tier-params'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { isExecKilledError } from '../../../../shared/git/remotes/git-remote-error'
import {
  resolveEffectiveWorktreeBase,
  resolveWorktreeBaseCommitOid
} from '../../../git/worktrees/creation/worktree-base-ref-probe'
import {
  foldGitRefNameCase,
  getBranchConflictKind,
  getBranchConflictKindStrict,
  resolveBranchConflictOrFlatten,
  type BranchConflictKind
} from '../../../git/refs/resolution/repo-branch-conflict'
import { exactNameBranchConflict } from '../../../workspaces/creation/worktree-create-exact-name'
import { listWorktrees } from '../../../git/worktrees/catalog/worktree-scan-cache'
import { computeValidatedBranchName } from '../../../ipc/worktrees/creation/worktree-branch-name'
import { sanitizeWorktreeBranchSegments } from '../../../ipc/worktrees/paths/worktree-name-sanitization'
import { getHostedReviewForBranch } from '../../../source-control/hosted-review'
import {
  getSelectedReviewBranch,
  getSelectedReviewLookupHints,
  type SelectedReviewBranchInput
} from '../../integrations/reviews/selected-review-branch'
import { hasLocalGitOptions, normalizeLocalBranchName } from '../catalog/runtime-worktree-selection'
import type { HostedReviewExecutionOptions } from '../../../source-control/hosted-review-git-options'

export async function resolveCreateBranchName(
  repoPath: string,
  branchNameOverride: string | undefined,
  sanitizedName: string,
  settings: { branchPrefix: string; branchPrefixCustom?: string },
  username: string | null,
  gitOptions: { wslDistro?: string; admissionTier?: GitAdmissionTier } = {},
  /** For a new branch named by the user: clean a name Git rejects instead of failing, without a prefix. */
  cleanInvalidOverride?: { gitPlatform: NodeJS.Platform }
): Promise<string> {
  if (!branchNameOverride) {
    return computeValidatedBranchName(
      sanitizedName,
      { ...settings, branchPrefix: settings.branchPrefix as BranchPrefixStrategy },
      username
    )
  }
  if (branchNameOverride.startsWith('-')) {
    throw new Error('Branch name must not start with "-"')
  }
  const checkRefFormat = (name: string) =>
    gitExecFileAsync(['check-ref-format', '--branch', name], { cwd: repoPath, ...gitOptions })
  try {
    await checkRefFormat(branchNameOverride)
    return branchNameOverride
  } catch (error) {
    // Why: clean only a name Git refused (exit 128); a timeout or a failed run says nothing about the name.
    const rejected = (error as { code?: unknown } | null)?.code === 128 && !isExecKilledError(error)
    const cleaned =
      cleanInvalidOverride && rejected
        ? sanitizeWorktreeBranchSegments(branchNameOverride, cleanInvalidOverride.gitPlatform)
        : ''
    if (!cleaned || cleaned === branchNameOverride) {
      throw error
    }
    await checkRefFormat(cleaned)
    return cleaned
  }
}

export async function canCheckoutExistingLocalBranch(
  repoPath: string,
  branchName: string,
  baseBranch: string,
  gitOptions: { wslDistro?: string; admissionTier?: GitAdmissionTier } = {},
  explicitReuse = false
): Promise<boolean> {
  let localHead = ''
  if (explicitReuse) {
    try {
      const { stdout } = await gitExecFileAsync(
        ['rev-parse', '--verify', '--quiet', `refs/heads/${branchName}^{commit}`],
        { cwd: repoPath, ...gitOptions }
      )
      localHead = stdout.trim()
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 1)) {
        throw error
      }
      return false
    }
    if (!localHead) {
      return false
    }
  } else {
    // Implicit reuse requires the exact local branch ref and commit, never a tag named `refs/heads/<branch>`.
    localHead =
      (await resolveWorktreeBaseCommitOid(repoPath, `refs/heads/${branchName}`, gitOptions)) ?? ''
    if (!localHead) {
      return false
    }
  }
  const hasExactBranchRef = async (name: string): Promise<boolean> => {
    // Loose refs can resolve aliases on case-insensitive filesystems; require Git's stored spelling.
    const ref = `refs/heads/${name}`
    const { stdout } = await gitExecFileAsync(['for-each-ref', '--format=%(refname)', ref], {
      cwd: repoPath,
      ...gitOptions
    })
    return stdout.split(/\r?\n/).includes(ref)
  }
  if (explicitReuse && !(await hasExactBranchRef(branchName))) {
    throw new Error(
      `Branch "${branchName}" resolves to a differently named ref. Select its exact branch name, or turn off Reuse branch.`
    )
  }
  if (!explicitReuse) {
    // Always compare against the resolved base commit so a local branch named after a tracking ref or OID cannot bypass the check.
    let baseHead: string | null = null
    try {
      const resolved = await resolveEffectiveWorktreeBase(
        repoPath,
        baseBranch,
        undefined,
        gitOptions
      )
      baseHead =
        resolved.effectiveBaseOid ??
        (await resolveWorktreeBaseCommitOid(repoPath, resolved.effectiveBase, gitOptions))
    } catch {
      return false
    }
    if (!baseHead || baseHead !== localHead) {
      return false
    }
  }
  const worktrees = await listWorktrees(repoPath, gitOptions)
  let busy = worktrees.find((worktree) => normalizeLocalBranchName(worktree.branch) === branchName)
  if (!busy) {
    // Why: macOS Git resolves case and NFC/NFD aliases to one stored ref; Linux keeps them distinct.
    // Explicit reuse already verified that the requested spelling is stored exactly.
    for (const worktree of worktrees) {
      const checkedOutBranch = normalizeLocalBranchName(worktree.branch)
      if (
        foldGitRefNameCase(checkedOutBranch) === foldGitRefNameCase(branchName) &&
        ((!explicitReuse && !(await hasExactBranchRef(branchName))) ||
          !(await hasExactBranchRef(checkedOutBranch)))
      ) {
        busy = worktree
        break
      }
    }
  }
  if (explicitReuse && busy) {
    throw new Error(
      `Branch "${branchName}" is already checked out at "${busy.path}". Open that workspace, or turn off Reuse branch to create a separate branch.`
    )
  }
  return !busy
}

export async function resolveCandidateBranchConflict(args: {
  repoPath: string
  branchName: string
  baseBranch: string
  exactName: boolean
  preferExistingBranch: boolean
  allowImplicitReuse: boolean
  gitOptions: { wslDistro?: string; admissionTier?: GitAdmissionTier }
}): Promise<{
  branchName: string
  conflict: BranchConflictKind | null
  checkoutExistingBranch: boolean
}> {
  let checkoutExistingBranch = false
  const tryExistingBranch = async (candidateBranch: string): Promise<boolean> => {
    checkoutExistingBranch = await canCheckoutExistingLocalBranch(
      args.repoPath,
      candidateBranch,
      args.baseBranch,
      args.gitOptions
    )
    return checkoutExistingBranch
  }
  checkoutExistingBranch =
    args.allowImplicitReuse &&
    args.preferExistingBranch &&
    (await tryExistingBranch(args.branchName))
  if (args.exactName) {
    const conflict = exactNameBranchConflict(
      await getBranchConflictKindStrict(args.repoPath, args.branchName, undefined, args.gitOptions),
      args.branchName
    )
    return { branchName: args.branchName, conflict, checkoutExistingBranch }
  }
  if (checkoutExistingBranch) {
    return { branchName: args.branchName, conflict: null, checkoutExistingBranch }
  }
  const resolved = await resolveBranchConflictOrFlatten({
    branchName: args.branchName,
    checkConflict: (candidateBranch) =>
      getBranchConflictKind(
        args.repoPath,
        candidateBranch,
        args.allowImplicitReuse ? args.baseBranch : undefined,
        args.gitOptions,
        args.allowImplicitReuse &&
          (!args.preferExistingBranch || candidateBranch !== args.branchName)
          ? () => tryExistingBranch(candidateBranch)
          : undefined
      )
  })
  return { ...resolved, checkoutExistingBranch }
}

export function getLocalGitHubPrForBranch(
  repoPath: string,
  branchName: string,
  gitOptions: { wslDistro?: string }
): ReturnType<typeof getPRForBranch> {
  return hasLocalGitOptions(gitOptions)
    ? getPRForBranch(repoPath, branchName, null, null, null, {
        localGitExecOptions: gitOptions
      })
    : getPRForBranch(repoPath, branchName)
}

export async function getSelectedHostedReviewForBranch(
  repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>,
  branchName: string,
  args: SelectedReviewBranchInput,
  executionOptions: HostedReviewExecutionOptions = {}
): Promise<{ matchesSelected: boolean; number: number } | null> {
  const selectedReview = getSelectedReviewBranch(args)
  if (!selectedReview) {
    return null
  }
  const review = await getHostedReviewForBranch({
    repoPath: repo.path,
    executionHostId: getStoredRepoExecutionHostId(repo),
    branch: branchName,
    ...executionOptions,
    ...getSelectedReviewLookupHints(args)
  })
  return review
    ? {
        matchesSelected:
          review.provider === selectedReview.provider && review.number === selectedReview.number,
        number: review.number
      }
    : null
}
