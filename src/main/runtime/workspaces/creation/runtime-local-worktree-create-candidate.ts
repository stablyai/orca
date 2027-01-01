import type { Repo } from '#shared/repository/repo-types'
import { withStoredBranchPrefixCase } from '../../../workspaces/creation/stored-branch-prefix'
import { WorktreeCreateCollisionError } from '#shared/new-workspace/worktree-create-collision'
import { getLocalGitHubPrForBranch } from '../../../github/client/lookup/local-worktree-branch-pr'
import {
  computeWorktreePath,
  ensurePathWithinWorkspace,
  getWorktreeNameGitPlatform,
  sanitizeWorktreeName,
  sanitizeWorktreeBranchName,
  type getWorktreePathSettings
} from '../../../workspaces/paths/worktree-logic'
import { resolveWorktreeCreateDisplayNameRequest } from '../../../workspaces/creation/worktree-display-name'
import { exactNameTakenError } from '../../../workspaces/creation/worktree-create-exact-name'
import {
  getBranchNameOverrideCandidate,
  getGeneratedWorktreeCreateCandidate,
  getSuffixAfterHighestTakenBranch,
  getWorktreeCreateCandidate,
  WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS
} from '../../../workspaces/creation/worktree-create-candidates'
import { isGeneratedWorktreeCreateName } from '#shared/new-workspace/worktree-create-retry-policy'
import {
  createRetiredNameLookup,
  type RetiredNameRegistry
} from '#shared/worktree/naming/retired-name-registry'
import { getRetiredNameRegistryForRepo } from '../../../workspaces/removal/retirement/worktree-name-retirement'
import type {
  RuntimeManagedWorktreeCreateArgs,
  RuntimeLocalWorktreeCreateCandidate
} from './runtime-managed-worktree-create-types'
import {
  isAllowedPushTargetRemoteConflict,
  isMatchingSelectedGitHubPr
} from '../../../workspaces/creation/selected-review-branch'
import {
  findSelectedReview,
  allowsImplicitBranchReuse,
  resolveCandidateBranchConflict,
  resolveCreateBranchName
} from '../../../workspaces/creation/worktree-create-branch'
import type { BranchConflictKind } from '../../../git/refs/resolution/repo-branch-conflict'
import { runtimePathExists } from '../catalog/runtime-worktree-filesystem'
import { assertNoPendingWorktreeRemovalConflict } from '../../../workspaces/removal/worktree-removal-table'
import { isWorktreePathReserved } from '../../../workspaces/creation/reserved-worktree-path'
import type { WorktreeCreatePathClaim } from '../../../workspaces/creation/worktree-create-in-flight'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { HostedReviewExecutionOptions } from '../../../source-control/hosted-review-git-options'
import type { RemoteTrackingBase } from '../../repositories/runtime-remote-fetch-controller'
import { resolveLegacyRemoteBranch } from './runtime-local-worktree-create-legacy-branch'
import { resolveExplicitReuseBranch } from './runtime-local-worktree-create-explicit-reuse'

type BranchSettings = ReturnType<typeof getWorktreePathSettings> & {
  branchPrefix: string
  branchPrefixCustom?: string
}

type CreateCandidateArgs = {
  request: RuntimeManagedWorktreeCreateArgs
  repo: Repo
  settings: BranchSettings
  worktreePathSettings: ReturnType<typeof getWorktreePathSettings>
  workspaceRoot: string
  username: string
  hasGitCompanion?: boolean
  store?: RuntimeStore
  baseBranch: string
  remoteTrackingBase?: RemoteTrackingBase | null
  localWorktreeGitOptions: { wslDistro?: string }
  hostedReviewExecutionContext?: HostedReviewExecutionOptions
  pathClaim: WorktreeCreatePathClaim
}

type ReusedBranch = { branchName: string; checkoutExistingBranch: boolean }

type FreeCandidate = Pick<
  RuntimeLocalWorktreeCreateCandidate,
  | 'effectiveRequestedName'
  | 'effectiveSanitizedName'
  | 'branchName'
  | 'checkoutExistingBranch'
  | 'worktreePath'
  | 'nameFallback'
>

export async function resolveRuntimeLocalWorktreeCreateCandidate(
  args: CreateCandidateArgs
): Promise<RuntimeLocalWorktreeCreateCandidate> {
  const gitPlatform = getWorktreeNameGitPlatform(args.repo.path, args.localWorktreeGitOptions)
  const sanitizedName = sanitizeWorktreeName(args.request.name, gitPlatform)
  const branchSafeName = sanitizeWorktreeBranchName(args.request.name, gitPlatform)
  const branchSettings =
    args.request.branchNameOverride || args.hasGitCompanion
      ? args.settings
      : await withStoredBranchPrefixCase(
          args.repo.path,
          args.localWorktreeGitOptions,
          args.settings,
          args.username
        )
  const shouldRetireGeneratedName =
    args.request.nameWasGenerated === true && isGeneratedWorktreeCreateName(sanitizedName)
  const retiredNameRegistry =
    shouldRetireGeneratedName && args.store
      ? await getRetiredNameRegistryForRepo(
          args.store,
          args.repo,
          args.store.getRepos(),
          args.settings
        )
      : null
  await assertNoPendingRemoval(args, sanitizedName, branchSafeName, branchSettings)
  const candidate = await findFreeCandidate(args, {
    sanitizedName,
    branchSafeName,
    branchSettings,
    shouldRetireGeneratedName,
    retiredNameRegistry,
    reusedBranch: await resolveReusedBranch(args, sanitizedName)
  })
  const displayNameRequest = resolveWorktreeCreateDisplayNameRequest(
    args.request.displayName,
    args.request.displayNameKind,
    args.request.name,
    args.request.cliProvenance?.kind === 'created-by-cli',
    args.request.nameWasGenerated === true
  )
  return {
    ...candidate,
    requestedDisplayName: displayNameRequest.value,
    displayNameKind: displayNameRequest.kind
  }
}

/** Tries name candidates in order until one has a free branch and a claimed path. */
async function findFreeCandidate(
  args: CreateCandidateArgs,
  {
    sanitizedName,
    branchSafeName,
    branchSettings,
    shouldRetireGeneratedName,
    retiredNameRegistry,
    reusedBranch
  }: {
    sanitizedName: string
    branchSafeName: string
    branchSettings: BranchSettings
    shouldRetireGeneratedName: boolean
    retiredNameRegistry: RetiredNameRegistry | null
    reusedBranch: ReusedBranch | null
  }
): Promise<FreeCandidate> {
  const { request, repo, settings, localWorktreeGitOptions: gitOptions } = args
  const exactName = request.branchIntent === 'create-exact'
  const isRetiredName = retiredNameRegistry ? createRetiredNameLookup(retiredNameRegistry) : null
  const maxAttempts =
    shouldRetireGeneratedName || reusedBranch || request.branchNameOverride
      ? WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS
      : WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS * 2
  let branchName = ''
  let adoptedBranch: string | null = null
  let conflict: BranchConflictKind | null = null

  for (let suffix = 1, attempts = 0; attempts < maxAttempts; suffix += 1) {
    if (exactName && suffix > 1) {
      throw exactNameTakenError(request.name)
    }
    if (attempts === WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS) {
      suffix = await getSuffixAfterHighestTakenBranch(repo.path, branchName, suffix - 1, gitOptions)
    }
    const candidate = shouldRetireGeneratedName
      ? getGeneratedWorktreeCreateCandidate(
          sanitizedName,
          suffix,
          retiredNameRegistry?.exhaustedTiers
        )
      : getWorktreeCreateCandidate(sanitizedName, suffix)
    if (isRetiredName?.(candidate)) {
      continue
    }
    attempts += 1
    const names = {
      effectiveRequestedName:
        !shouldRetireGeneratedName && request.name.trim()
          ? getWorktreeCreateCandidate(request.name, suffix)
          : candidate,
      effectiveSanitizedName: candidate
    }
    const explicitRequestedName =
      request.nameWasGenerated !== true ? request.name.trim() || undefined : undefined
    const nameFallbackFor = (resolvedBranchName: string) =>
      suffix > 1 && explicitRequestedName
        ? {
            nameFallback: {
              requestedName: explicitRequestedName,
              createdName: candidate,
              branchName: resolvedBranchName
            }
          }
        : {}
    if (reusedBranch) {
      const worktreePath = await claimFreePath(args, candidate)
      if (worktreePath) {
        return {
          ...names,
          ...reusedBranch,
          worktreePath,
          ...nameFallbackFor(reusedBranch.branchName)
        }
      }
      continue
    }

    const spellBranchName = (prefixSettings: BranchSettings) =>
      resolveCreateBranchName(
        repo.path,
        adoptedBranch ?? getBranchNameOverrideCandidate(request.branchNameOverride, suffix),
        shouldRetireGeneratedName ? candidate : getWorktreeCreateCandidate(branchSafeName, suffix),
        prefixSettings,
        args.username,
        gitOptions
      )
    branchName = await spellBranchName(branchSettings)
    const resolvedBranch = await resolveCandidateBranchConflict({
      repoPath: repo.path,
      branchName,
      configuredBranchName:
        branchSettings === settings ? branchName : await spellBranchName(settings),
      baseBranch: args.baseBranch,
      exactName,
      preferExistingBranch: Boolean(request.branchNameOverride || adoptedBranch),
      allowImplicitReuse: allowsImplicitBranchReuse(request),
      gitOptions
    })
    branchName = resolvedBranch.branchName
    const { checkoutExistingBranch } = resolvedBranch
    if (checkoutExistingBranch) {
      // Path retries must retain the adopted branch.
      adoptedBranch ??= branchName
    }
    // A selected review may adopt its remote branch, but exact mode only creates a new one.
    const isSelectedReviewBranch =
      !exactName &&
      isAllowedPushTargetRemoteConflict(resolvedBranch.conflict, branchName, request) &&
      (await isBranchOfSelectedReview(args, branchName))
    conflict = isSelectedReviewBranch ? null : resolvedBranch.conflict
    if (conflict) {
      continue
    }
    if (
      !checkoutExistingBranch &&
      !isSelectedReviewBranch &&
      (await hasUnselectedGitHubPr(args, branchName))
    ) {
      continue
    }
    const worktreePath = await claimFreePath(args, candidate)
    if (worktreePath) {
      return {
        ...names,
        branchName,
        checkoutExistingBranch,
        worktreePath,
        ...nameFallbackFor(branchName)
      }
    }
  }

  if (conflict) {
    throw new WorktreeCreateCollisionError(
      `Branch "${branchName}" already exists ${conflict === 'local' ? 'locally' : 'on a remote'}.`
    )
  }
  throw new Error(
    `Could not find an available worktree path for "${sanitizedName}". Pick a different worktree name.`
  )
}

async function assertNoPendingRemoval(
  args: CreateCandidateArgs,
  sanitizedName: string,
  branchSafeName: string,
  branchSettings: BranchSettings
): Promise<void> {
  const { request, repo } = args
  if (request.nameWasGenerated === true && !request.branchNameOverride) {
    return
  }
  assertNoPendingWorktreeRemovalConflict(repo.path, {
    worktreePath:
      request.nameWasGenerated === true ? undefined : getCandidatePath(args, sanitizedName),
    branch:
      request.branchNameOverride ||
      (await resolveCreateBranchName(
        repo.path,
        undefined,
        branchSafeName,
        branchSettings,
        args.username,
        args.localWorktreeGitOptions
      ))
  })
}

async function resolveReusedBranch(
  args: CreateCandidateArgs,
  sanitizedName: string
): Promise<ReusedBranch | null> {
  const legacyBranch = await resolveLegacyRemoteBranch({ ...args, sanitizedName })
  return legacyBranch
    ? { branchName: legacyBranch, checkoutExistingBranch: false }
    : resolveExplicitReuseBranch({ ...args, sanitizedName })
}

function getCandidatePath(args: CreateCandidateArgs, sanitizedName: string): string {
  return ensurePathWithinWorkspace(
    computeWorktreePath(
      sanitizedName,
      args.repo.path,
      args.worktreePathSettings,
      args.workspaceRoot
    ),
    args.workspaceRoot
  )
}

async function claimFreePath(
  args: CreateCandidateArgs,
  sanitizedName: string
): Promise<string | null> {
  const worktreePath = getCandidatePath(args, sanitizedName)
  // Orca owns the path until background removal settles, and while it is archived.
  const isFree =
    !isWorktreePathReserved(args.store, args.repo, worktreePath) &&
    !(await runtimePathExists(worktreePath)) &&
    args.pathClaim.claim(worktreePath)
  return isFree ? worktreePath : null
}

async function isBranchOfSelectedReview(
  args: CreateCandidateArgs,
  branchName: string
): Promise<boolean> {
  const review = await findSelectedReview(
    { args: args.request, repo: args.repo, gitOptions: args.localWorktreeGitOptions },
    branchName,
    args.hostedReviewExecutionContext
  )
  return review?.matchesSelected === true
}

async function hasUnselectedGitHubPr(
  args: CreateCandidateArgs,
  branchName: string
): Promise<boolean> {
  // GitHub may be unreachable, rate-limited, or signed out.
  const existingPR = await getLocalGitHubPrForBranch(
    args.repo.path,
    branchName,
    args.localWorktreeGitOptions
  ).catch(() => null)
  return existingPR !== null && !isMatchingSelectedGitHubPr(existingPR, args.request, branchName)
}
