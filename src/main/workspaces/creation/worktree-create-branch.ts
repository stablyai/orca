import { getStoredRepoExecutionHostId } from '../execution-host/repo-execution-host'
import type { BranchPrefixStrategy } from '#shared/ui-chrome/ui-chrome-types'
import { isPosixAbsolutePath } from '#shared/file-access/cross-platform-path'
import type { Repo } from '#shared/repository/repo-types'
import type { CreateWorktreeArgs } from '#shared/worktree/create-types'
import type { Worktree } from '#shared/worktree/types'
import type { GitAdmissionTier } from '#shared/rpc-contract/source-control/git-admission-tier-params'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import {
  resolveEffectiveWorktreeBase,
  resolveWorktreeBaseCommitOid
} from '../../git/worktrees/creation/worktree-base-ref-probe'
import {
  BranchNamespaceConflictError,
  foldGitRefNameCase,
  getBranchConflictKind,
  getBranchConflictKindStrict,
  resolveBranchConflictOrFlatten,
  type BranchConflictKind
} from '../../git/refs/resolution/repo-branch-conflict'
import { getLocalGitHubPrForBranch } from '../../github/client/lookup/local-worktree-branch-pr'
import { findCompanionBranchConflict, type CompanionBranchRepo } from './companion-branch-conflict'
import { exactNameBranchConflict } from './worktree-create-exact-name'
import { listWorktrees } from '../../git/worktrees/catalog/worktree-scan-cache'
import { computeValidatedBranchName } from './worktree-branch-name'
import { getWorktreeNameGitPlatform } from '../paths/worktree-name-sanitization'
import {
  getSelectedReviewBranch,
  getSelectedReviewLookupHints,
  isMatchingSelectedGitHubPr,
  type SelectedReviewBranchInput
} from './selected-review-branch'
import { resolveRemoteTrackingBase } from '../../runtime/repositories/remote-tracking-base-resolution'
import { normalizeLocalBranchName } from '../../runtime/workspaces/catalog/runtime-worktree-selection'
import type { HostedReviewExecutionOptions } from '../../source-control/hosted-review-git-options'

export async function resolveCreateBranchName(
  repoPath: string,
  branchNameOverride: string | undefined,
  sanitizedName: string,
  settings: { branchPrefix: string; branchPrefixCustom?: string },
  username: string | null,
  gitOptions: { wslDistro?: string; admissionTier?: GitAdmissionTier } = {}
): Promise<string> {
  if (!branchNameOverride) {
    return computeValidatedBranchName(
      sanitizedName,
      { ...settings, branchPrefix: settings.branchPrefix as BranchPrefixStrategy },
      username,
      getWorktreeNameGitPlatform(repoPath, gitOptions)
    )
  }
  if (branchNameOverride.startsWith('-')) {
    throw new Error('Branch name must not start with "-"')
  }
  await gitExecFileAsync(['check-ref-format', '--branch', branchNameOverride], {
    cwd: repoPath,
    ...gitOptions
  })
  return branchNameOverride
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
    // The workspace list hides these, so there is no workspace to open.
    const isLostLinuxWorkspace =
      process.platform === 'win32' &&
      !gitOptions.wslDistro &&
      busy.prunable === true &&
      isPosixAbsolutePath(busy.path)
    if (isLostLinuxWorkspace) {
      throw new Error(
        `Branch ${branchName} is reserved by a workspace at ${busy.path}, which Orca can't open from here. To continue from its latest commit, select the local branch ${branchName} and create a new branch instead of using the existing one.`
      )
    }
    throw new Error(
      `Branch "${branchName}" is already checked out at "${busy.path}". Open that workspace, or turn off Reuse branch to create a separate branch.`
    )
  }
  return !busy
}

/** Nobody asked for a generated name's branch, so one already there is a leftover to skip. */
export function allowsImplicitBranchReuse(
  request: Pick<CreateWorktreeArgs, 'branchIntent' | 'branchNameOverride' | 'nameWasGenerated'>
): boolean {
  return (
    request.branchIntent !== 'create-new' &&
    request.branchIntent !== 'create-exact' &&
    (request.nameWasGenerated !== true || Boolean(request.branchNameOverride))
  )
}

export async function resolveCandidateBranchConflict(args: {
  repoPath: string
  branchName: string
  /** `branchName` before its prefix took the repo's stored case; a remote may hold that spelling. */
  configuredBranchName: string
  baseBranch: string
  exactName: boolean
  preferExistingBranch: boolean
  allowImplicitReuse: boolean
  gitOptions: { wslDistro?: string; admissionTier?: GitAdmissionTier }
  /** Other repos that will create the same branch; a name taken in one is taken in all. */
  companionRepos: readonly CompanionBranchRepo[]
}): Promise<{
  branchName: string
  conflict: BranchConflictKind | null
  checkoutExistingBranch: boolean
}> {
  let checkoutExistingBranch = false
  let { branchName } = args
  // A create from the remote's own configured-spelling branch must keep updating that branch.
  if (args.allowImplicitReuse && !args.exactName && branchName !== args.configuredBranchName) {
    const remoteBase = await resolveRemoteTrackingBase(
      args.repoPath,
      args.baseBranch,
      args.gitOptions
    )
    if (remoteBase?.branch === args.configuredBranchName) {
      branchName = args.configuredBranchName
    }
  }
  const tryExistingBranch = async (candidateBranch: string): Promise<boolean> => {
    checkoutExistingBranch = await canCheckoutExistingLocalBranch(
      args.repoPath,
      candidateBranch,
      args.baseBranch,
      args.gitOptions
    )
    return checkoutExistingBranch
  }
  // A create that continues its base branch must keep that branch's name.
  const isBaseBranch = async (candidateBranch: string): Promise<boolean> =>
    [candidateBranch, `refs/heads/${candidateBranch}`].includes(args.baseBranch) ||
    (await resolveRemoteTrackingBase(args.repoPath, args.baseBranch, args.gitOptions))?.branch ===
      candidateBranch
  checkoutExistingBranch =
    args.allowImplicitReuse && args.preferExistingBranch && (await tryExistingBranch(branchName))
  if (args.exactName) {
    const conflict = exactNameBranchConflict(
      await getBranchConflictKindStrict(args.repoPath, branchName, undefined, args.gitOptions, [
        branchName,
        args.configuredBranchName
      ]),
      branchName
    )
    return { branchName, conflict, checkoutExistingBranch }
  }
  if (checkoutExistingBranch) {
    return { branchName, conflict: null, checkoutExistingBranch }
  }
  const resolved = await resolveBranchConflictOrFlatten({
    branchName,
    configuredBranchName: args.configuredBranchName,
    checkConflict: async (candidateBranch, configuredBranch) => {
      const [conflict, companionConflict] = await Promise.all([
        getBranchConflictKind(
          args.repoPath,
          candidateBranch,
          args.allowImplicitReuse ? args.baseBranch : undefined,
          args.gitOptions,
          args.allowImplicitReuse && (!args.preferExistingBranch || candidateBranch !== branchName)
            ? () => tryExistingBranch(candidateBranch)
            : undefined,
          [candidateBranch, configuredBranch]
        ),
        findCompanionBranchConflict(args.companionRepos, candidateBranch)
      ])
      if (conflict || !companionConflict || (await isBaseBranch(candidateBranch))) {
        return conflict
      }
      checkoutExistingBranch = false
      if (companionConflict instanceof BranchNamespaceConflictError) {
        throw companionConflict
      }
      return companionConflict
    }
  })
  return { ...resolved, checkoutExistingBranch }
}

async function getSelectedHostedReviewForBranch(
  repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>,
  branchName: string,
  args: SelectedReviewBranchInput,
  executionOptions: HostedReviewExecutionOptions
): Promise<{ matchesSelected: boolean; number: number } | null> {
  const selectedReview = getSelectedReviewBranch(args)
  if (!selectedReview) {
    return null
  }
  const { getHostedReviewForBranch } = await import('../../source-control/hosted-review')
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

/** The review on this branch, and whether it is the one the create selected; null when unknown. */
export async function findSelectedReview(
  {
    args,
    repo,
    gitOptions
  }: {
    args: SelectedReviewBranchInput & Pick<Worktree, 'linkedWorkItem' | 'linkedItems'>
    repo: Repo
    gitOptions: { wslDistro?: string }
  },
  branchName: string,
  executionOptions: HostedReviewExecutionOptions = {}
): Promise<{ matchesSelected: boolean; number: number } | null> {
  const selectedReview = getSelectedReviewBranch(args)
  try {
    if (selectedReview?.provider !== 'github') {
      return await getSelectedHostedReviewForBranch(repo, branchName, args, executionOptions)
    }
    const existingPR = await getLocalGitHubPrForBranch(repo.path, branchName, gitOptions, {
      number: selectedReview.number,
      request: args,
      preference: repo.issueSourcePreference
    })
    return existingPR
      ? {
          matchesSelected: isMatchingSelectedGitHubPr(existingPR, args, branchName),
          number: existingPR.number
        }
      : null
  } catch {
    return null
  }
}
