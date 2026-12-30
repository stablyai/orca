import {
  preparePRBranchRead,
  readRecentPhonePROutcome
} from '../../../github/client/lookup/pr-for-branch-outcome'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '#shared/github/repositories/repository-identity'
import type {
  GitHubPRRefreshReason,
  PRSnapshotReply
} from '#shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { Repo } from '#shared/repository/repo-types'
import type { HostPROutcomeRecorder } from '../../../github/pull-requests/refresh/host-pr-cache-backfill'
import type { DeviceScope } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  admissionTierForRefreshReason,
  bypassesFreshnessDelay
} from '../../../github/pull-requests/refresh/pr-refresh-candidate-policy'
import type { GitHubPRBranchLookupOptions } from '../../../github/client/lookup/pull-request-lookup-data'
import {
  runHostedPRRead,
  runHostedPRSnapshot
} from '../../../github/pull-requests/refresh/pr-refresh-coordinator'
import { HOSTED_PR_COMPLETION_WAIT_MS } from '../../../github/pull-requests/refresh/hosted-pr-read-jobs'
import type {
  CreateHostedReviewInput,
  CreateHostedReviewResult,
  CreateStackedHostedReviewInput,
  CreateStackedHostedReviewResult,
  HostedReviewCreationEligibility,
  HostedReviewCreationEligibilityArgs,
  HostedReviewForBranchReply,
  HostedReviewProvider
} from '#shared/source-control/hosted-review/hosted-review-contracts'
import type { GitAdmissionTier } from '#shared/rpc-contract/source-control/git-admission-tier-params'

import { detectHostedReviewProvider } from '../../../source-control/forge-provider-detection'
import { getStoredRepoExecutionHostId } from '../../../workspaces/execution-host/repo-execution-host'
import { hostedReviewSshConnectionId } from '../../../source-control/hosted-review-execution-host'
import {
  createHostedReview,
  getHostedReviewCreationEligibility
} from '../../../source-control/hosted-review-creation'
import type { HostedReviewExecutionOptions } from '../../../source-control/hosted-review-git-options'
import { readHostedReviewTemplate } from '../../../source-control/pull-request-template'
import { createStackedHostedReview } from '../../../source-control/stacked-hosted-review-creation'
import { guardWslUncPathAccess } from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  readRuntimeRepoIdentity,
  type RepoIdentityReadOptions
} from './runtime-repo-identity-reads'
import {
  readRuntimeHostedReviewForBranch,
  type RuntimeHostedReviewForBranchArgs
} from './runtime-hosted-review-for-branch'
import {
  getHostedReviewCreationOptions,
  type HostedReviewCheckouts
} from '../../workspaces/source-control/hosted-review-checkouts'
import { readPRBaseRemote } from '../../../github/repositories/pr-base-remote'
import { readGitHubRepoPathUnlessWslStopped } from '../../../github/repositories/github-repo-routing'

type HostedReviewTargetArgs = { repoSelector: string; worktreeSelector?: string }

type RuntimeHostedReviewCommandsDeps = {
  resolveRepo: (selector: string) => Promise<Repo>
  resolveTarget: HostedReviewCheckouts['targetOf']
  getExecutionOptions: (
    repo: Repo,
    admissionTier?: GitAdmissionTier
  ) => HostedReviewExecutionOptions | undefined
  recordCreated: (repoId: string, number: number, url: string) => void
  recordPROutcome?: HostPROutcomeRecorder
}

export class RuntimeHostedReviewCommands {
  constructor(private readonly deps: RuntimeHostedReviewCommandsDeps) {}

  async getRepoSlug(
    repoSelector: string,
    readOptions?: RepoIdentityReadOptions
  ): Promise<GitHubOwnerRepo | null> {
    const repo = await this.deps.resolveRepo(repoSelector)
    return readRuntimeRepoIdentity('slug', repo, this.deps, readOptions)
  }

  async getRepoUpstream(
    repoSelector: string,
    readOptions?: RepoIdentityReadOptions
  ): Promise<GitHubOwnerRepo | null> {
    const repo = await this.deps.resolveRepo(repoSelector)
    return readRuntimeRepoIdentity('upstream', repo, this.deps, readOptions)
  }

  async getRepoPRForBranch({
    repoSelector,
    branch,
    linkedPRNumber,
    fallbackPRNumber,
    acceptMergedFallbackPR,
    currentHeadOid,
    reason,
    userRefresh,
    clientKind,
    signal,
    acceptRevalidationOnly = false,
    selected = false,
    linkedPRUrl,
    wakeWslDistro = false
  }: {
    repoSelector: string
    branch: string
    linkedPRNumber?: number | null
    fallbackPRNumber?: number | null
    acceptMergedFallbackPR?: boolean
    currentHeadOid?: string | null
    reason?: GitHubPRRefreshReason
    userRefresh?: boolean
    clientKind?: DeviceScope
    signal?: AbortSignal
    acceptRevalidationOnly?: boolean
    selected?: boolean
    linkedPRUrl?: string
    wakeWslDistro?: boolean
  }): Promise<PRSnapshotReply> {
    const deadline = Date.now() + HOSTED_PR_COMPLETION_WAIT_MS
    const repo = await this.deps.resolveRepo(repoSelector)
    const answer = async (outcome: PRSnapshotReply): Promise<PRSnapshotReply> => {
      if ('kind' in outcome && outcome.kind === 'found') {
        this.deps.recordCreated(repo.id, outcome.pr.number, outcome.pr.url)
      }
      this.deps.recordPROutcome?.(repo, branch, outcome, { linkedPRNumber, currentHeadOid })
      if (!('kind' in outcome) || outcome.kind !== 'found' || !outcome.pr.prRepo) {
        return outcome
      }
      // Added to this answer only, so no stored PR keeps a remote that has since moved.
      const baseRemote = await readPRBaseRemote(
        repo.path,
        outcome.pr.prRepo,
        connectionId,
        lookupOptions.localGitExecOptions
      )
      return baseRemote ? { ...outcome, pr: { ...outcome.pr, baseRemote } } : outcome
    }
    const lookupOptions: GitHubPRBranchLookupOptions = {
      ...this.deps.getExecutionOptions(
        repo,
        reason ? admissionTierForRefreshReason(reason) : undefined
      )
    }
    if (userRefresh === true) {
      lookupOptions.userRefresh = true
    }
    if (reason && bypassesFreshnessDelay(reason)) {
      lookupOptions.resetQuietBackoff = true
    }
    if (acceptMergedFallbackPR === true) {
      lookupOptions.acceptMergedFallbackPR = true
    }
    if (typeof currentHeadOid === 'string' && currentHeadOid.trim().length > 0) {
      lookupOptions.currentHeadOid = currentHeadOid.trim()
    }
    if (linkedPRUrl) {
      lookupOptions.linkedPRUrl = linkedPRUrl
    }
    const connectionId = hostedReviewSshConnectionId(getStoredRepoExecutionHostId(repo))
    // Legacy phone reads retain their narrower thirty-second reuse contract.
    if (clientKind === 'mobile' && reason === undefined) {
      const recent = await readRecentPhonePROutcome(
        repo.path,
        branch,
        linkedPRNumber ?? null,
        connectionId,
        fallbackPRNumber ?? null,
        lookupOptions
      )
      if (recent) {
        return answer(recent)
      }
    }
    const candidate = {
      cacheKey: `${repo.path}::${branch}`,
      repoKind: repo.kind ?? ('git' as const),
      repoId: repo.id,
      repoPath: repo.path,
      branch,
      connectionId,
      currentHeadOid: lookupOptions.currentHeadOid ?? null,
      linkedPRNumber: linkedPRNumber ?? null,
      ...(linkedPRUrl ? { linkedPRUrl } : {}),
      fallbackPRNumber: linkedPRNumber == null ? (fallbackPRNumber ?? null) : null,
      localGitOptions: lookupOptions.localGitExecOptions,
      isSelected: reason === 'swr' && userRefresh !== true && selected
    }
    // Sidebar cards and phones poll this; only an explicit wake may start a stopped distro.
    const outcome = await readGitHubRepoPathUnlessWslStopped(
      repo.path,
      lookupOptions.localGitExecOptions?.wslDistro,
      async () => {
        const prepared = await preparePRBranchRead(
          repo.path,
          branch,
          linkedPRNumber ?? null,
          connectionId,
          linkedPRNumber == null ? (fallbackPRNumber ?? null) : null,
          lookupOptions
        )
        return reason === 'swr' && userRefresh !== true
          ? runHostedPRSnapshot(candidate, prepared, deadline, signal, acceptRevalidationOnly)
          : runHostedPRRead(candidate, prepared)
      },
      wakeWslDistro ? { wake: true } : {}
    )
    return answer(outcome)
  }

  async detectHostedReviewProvider(repoSelector: string): Promise<HostedReviewProvider> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const executionOptions = this.deps.getExecutionOptions(repo)
    // Mobile probes on mount; do not wake a stopped WSL distro just to detect the forge.
    return guardWslUncPathAccess(
      repo.path,
      () =>
        detectHostedReviewProvider({
          repoPath: repo.path,
          executionHostId: getStoredRepoExecutionHostId(repo),
          ...executionOptions
        }),
      { wslDistro: executionOptions?.localGitExecOptions?.wslDistro }
    )
  }

  async getHostedReviewForBranch(
    args: RuntimeHostedReviewForBranchArgs
  ): Promise<HostedReviewForBranchReply> {
    const repo = await this.deps.resolveRepo(args.repoSelector)
    return readRuntimeHostedReviewForBranch(repo, args, this.deps)
  }

  async getHostedReviewCreationEligibility(
    args: Omit<HostedReviewCreationEligibilityArgs, 'repoPath'> & HostedReviewTargetArgs
  ): Promise<HostedReviewCreationEligibility> {
    const { repo, repoPath, baseRef } = await this.deps.resolveTarget(args)
    const executionOptions = this.deps.getExecutionOptions(repo, 'interactive')
    const wake = args.wakeWslDistro === true
    // A paired client's Source Control asks on mount; it must not start a stopped distro.
    return guardWslUncPathAccess(
      repo.path,
      () =>
        // The worktree may be in a distro its project isn't in.
        guardWslUncPathAccess(
          repoPath,
          async () => {
            const executionHostId = getStoredRepoExecutionHostId(repo)
            const eligibility = await getHostedReviewCreationEligibility({
              repoPath,
              executionHostId,
              branch: args.branch,
              base: args.base ?? null,
              savedBases:
                args.worktreeSelector && args.base == null
                  ? [baseRef, repo.worktreeBaseRef]
                  : undefined,
              hasUncommittedChanges: args.hasUncommittedChanges,
              hasUpstream: args.hasUpstream,
              ahead: args.ahead,
              behind: args.behind,
              linkedGitHubPR: args.linkedGitHubPR ?? null,
              fallbackGitHubPR:
                args.linkedGitHubPR == null ? (args.fallbackGitHubPR ?? null) : null,
              linkedGitLabMR: args.linkedGitLabMR ?? null,
              linkedBitbucketPR: args.linkedBitbucketPR ?? null,
              linkedAzureDevOpsPR: args.linkedAzureDevOpsPR ?? null,
              linkedGiteaPR: args.linkedGiteaPR ?? null,
              currentHeadOid: args.currentHeadOid ?? null,
              ...executionOptions
            })
            if (!args.includeTemplate) {
              return eligibility
            }
            const { draft, useTemplate } = repo.sourceControlAi?.prCreationDefaults ?? {}
            return {
              ...eligibility,
              projectDefaults: { draft: draft ?? null, useTemplate: useTemplate ?? null },
              body:
                useTemplate === false
                  ? ''
                  : await readHostedReviewTemplate(
                      repoPath,
                      hostedReviewSshConnectionId(executionHostId),
                      eligibility.provider
                    )
            }
          },
          { wake }
        ),
      {
        wake,
        wslDistro: executionOptions?.localGitExecOptions?.wslDistro
      }
    )
  }

  private async resolveCreationTarget(args: HostedReviewTargetArgs) {
    const { repo, repoPath } = await this.deps.resolveTarget(args)
    const executionOptions = await getHostedReviewCreationOptions(
      repo,
      this.deps.getExecutionOptions(repo, 'interactive')
    )
    return { repo, repoPath, executionOptions }
  }

  async createHostedReview(
    args: CreateHostedReviewInput & HostedReviewTargetArgs
  ): Promise<CreateHostedReviewResult> {
    const { repo, repoPath, executionOptions } = await this.resolveCreationTarget(args)
    const input = {
      provider: args.provider,
      base: args.base,
      head: args.head,
      title: args.title,
      body: args.body,
      draft: args.draft,
      ...(args.useTemplate !== undefined ? { useTemplate: args.useTemplate } : {})
    }
    const executionHostId = getStoredRepoExecutionHostId(repo)
    const result = await createHostedReview(repoPath, input, executionHostId, executionOptions)
    if (result.ok) {
      this.deps.recordCreated(repo.id, result.number, result.url)
    }
    return result
  }

  async createStackedHostedReview(
    args: CreateStackedHostedReviewInput & HostedReviewTargetArgs
  ): Promise<CreateStackedHostedReviewResult> {
    const { repo, repoPath, executionOptions } = await this.resolveCreationTarget(args)
    const result = await createStackedHostedReview(
      repoPath,
      {
        provider: args.provider,
        base: args.base,
        head: args.head,
        title: args.title,
        body: args.body,
        draft: args.draft,
        ...(args.useTemplate !== undefined ? { useTemplate: args.useTemplate } : {})
      },
      getStoredRepoExecutionHostId(repo),
      executionOptions
    )
    if (result.ok) {
      this.deps.recordCreated(repo.id, result.number, result.url)
    }
    return result
  }
}
