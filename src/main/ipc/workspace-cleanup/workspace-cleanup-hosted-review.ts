import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  hostedReviewForBranchOutcome,
  isPositiveHostedReviewNumber,
  type HostedReviewForBranchOutcome
} from '../../../shared/source-control/hosted-review/hosted-review-contracts'
import type {
  WorkspaceCleanupHostedReviewEvidence,
  WorkspaceCleanupMergeEvidence
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import type { WorkspaceAttachmentMetadata } from '../../../shared/workspace-attachments/workspace-attachment-legacy'
import { getReadonlyWorkspaceAttachments } from '../../../shared/workspace-attachments/workspace-attachments'
import { getProvenWorkspaceReferenceIdentity } from '../../../shared/workspace-attachments/workspace-reference-identity'
import type { WorkspaceAttachment, Worktree } from '../../../shared/worktree/types'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getForgeProviderForRepository } from '../../source-control/forge-provider-detection'
import { getGiteaRepoRef } from '../../gitea/repository-ref'
import { giteaApiBaseUrlForRepo } from '../../gitea/auth-config'
import { getLocalProjectGhExecOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError,
  throwIfWorkspaceCleanupScanAborted,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

type ReviewRepo = Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>
type ReviewWorktree = Pick<Worktree, 'hostId'> & WorkspaceAttachmentMetadata
export type WorkspaceCleanupHostedReviewRuntime = Partial<
  Pick<OrcaRuntimeService, 'getHostedReviewForBranch'>
>
export type WorkspaceCleanupHostedReviewReader = (
  worktree: Worktree,
  repo: Repo,
  knownIdentity?: WorkspaceCleanupHostedReviewEvidence
) => Promise<WorkspaceCleanupHostedReviewEvidence | undefined>

/** The pass shares the initiating provider answer; the generic cache's joined-read semantics stay intact. */
export function createWorkspaceCleanupHostedReviewReader(args: {
  store: RuntimeStore
  runtime?: WorkspaceCleanupHostedReviewRuntime
  signal?: AbortSignal
}): WorkspaceCleanupHostedReviewReader {
  const pending = new Map<string, Promise<HostedReviewForBranchOutcome | undefined>>()
  const routes = new Map<string, Promise<string | undefined>>()
  const ownsRepo = (repo: Repo) => {
    const owners = args.store.getRepos().filter((owner) => owner.id === repo.id)
    return (
      owners.length === 1 &&
      owners[0]?.path === repo.path &&
      getRepoExecutionHostId(owners[0]) === LOCAL_EXECUTION_HOST_ID
    )
  }
  const readRepoUrl = (repo: Repo): Promise<string | undefined> => {
    const key = JSON.stringify([repo.id, repo.path])
    let route = routes.get(key)
    if (!route) {
      route = withWorkspaceCleanupTimeout(
        async () => {
          const localGitExecOptions = getLocalProjectGhExecOptions(args.store, repo)
          const provider = await getForgeProviderForRepository({
            repoPath: repo.path,
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            localGitExecOptions
          })
          if (provider?.id !== 'gitea') {
            return undefined
          }
          const ref = await getGiteaRepoRef(repo.path, null, localGitExecOptions)
          // An API override may be a proxy; it cannot establish an otherwise unknown web identity.
          if (!ref || giteaApiBaseUrlForRepo(ref) !== ref.apiBaseUrl) {
            return undefined
          }
          return `${ref.webBaseUrl}/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`
        },
        WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
        'Timed out resolving cleanup review identity.',
        args.signal
      ).catch((error) => {
        if (error instanceof WorkspaceCleanupScanCancelledError) {
          throw error
        }
        return undefined
      })
      routes.set(key, route)
    }
    return route
  }
  return async (worktree, repo, knownIdentity) => {
    if (
      isFolderRepo(repo) ||
      !ownsRepo(repo) ||
      getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
      normalizeExecutionHostId(getWorktreeExecutionHostId(worktree, repo)) !==
        LOCAL_EXECUTION_HOST_ID ||
      !isPositiveHostedReviewNumber(worktree.linkedGiteaPR)
    ) {
      return undefined
    }
    throwIfWorkspaceCleanupScanAborted(args.signal)
    const number = worktree.linkedGiteaPR
    const attachment = getReadonlyWorkspaceAttachments(worktree).find(
      (item) =>
        item.provider === 'gitea' && item.type === 'pr' && item.number === number && item.url
    )
    const identity = attachment?.url
      ? {
          provider: 'gitea' as const,
          repoId: repo.id,
          repoPath: repo.path,
          number,
          url: attachment.url
        }
      : undefined
    const prior = readWorkspaceCleanupHostedReview(worktree, repo, knownIdentity)
    if (knownIdentity && !prior) {
      return undefined
    }
    const fallbackIdentity =
      readWorkspaceCleanupHostedReview(worktree, repo, identity) ??
      (prior
        ? {
            provider: prior.provider,
            repoId: prior.repoId,
            repoPath: prior.repoPath,
            number: prior.number,
            url: prior.url,
            ...(prior.identityUnverified ? { identityUnverified: true as const } : {})
          }
        : undefined)
    const fallback =
      fallbackIdentity && prior?.identityUnverified
        ? { ...fallbackIdentity, identityUnverified: true as const }
        : fallbackIdentity
    // Route and provider reads overlap, each bounded by the existing eight-second read deadline.
    const route = fallback ? Promise.resolve(undefined) : readRepoUrl(repo)
    const key = JSON.stringify([repo.id, repo.path, 'gitea', number])
    let answer = pending.get(key)
    if (!answer) {
      answer = !args.runtime?.getHostedReviewForBranch
        ? Promise.resolve(undefined)
        : withWorkspaceCleanupTimeout(
            async () =>
              hostedReviewForBranchOutcome(
                await args.runtime!.getHostedReviewForBranch!({
                  repoSelector: `id:${repo.id}`,
                  branch: '',
                  linkedGiteaPR: number,
                  admissionTier: 'background',
                  force: true,
                  reportReadOutcome: true
                })
              ),
            WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
            'Timed out reading cleanup review evidence.',
            args.signal
          ).catch((error) => {
            if (error instanceof WorkspaceCleanupScanCancelledError) {
              throw error
            }
            return undefined
          })
      pending.set(key, answer)
    }
    const [outcome, repoUrl] = await Promise.all([answer, route])
    throwIfWorkspaceCleanupScanAborted(args.signal)
    if (!ownsRepo(repo)) {
      return undefined
    }
    const known =
      fallback ??
      (repoUrl
        ? readWorkspaceCleanupHostedReview(worktree, repo, {
            provider: 'gitea',
            repoId: repo.id,
            repoPath: repo.path,
            number,
            url: `${repoUrl}/pulls/${number}`
          })
        : undefined)
    const review = outcome?.review
    if (!review || review.provider !== 'gitea' || review.number !== number) {
      return known
    }
    const evidence = {
      provider: 'gitea',
      repoId: repo.id,
      repoPath: repo.path,
      number,
      url: review.url,
      ...(outcome?.readOutcome === 'provider'
        ? { state: review.state, headSha: review.headSha }
        : {})
    } satisfies WorkspaceCleanupHostedReviewEvidence
    if (
      known &&
      !matchesWorkspaceCleanupHostedReview(
        { provider: known.provider, type: 'pr', number, url: known.url },
        repo,
        evidence
      )
    ) {
      return { ...known, identityUnverified: true }
    }
    if (known?.identityUnverified && outcome?.readOutcome !== 'provider') {
      return known
    }
    return readWorkspaceCleanupHostedReview(worktree, repo, evidence)
  }
}

export function withWorkspaceCleanupHostedReview(
  result: {
    merge: WorkspaceCleanupMergeEvidence
    headOid: string
    branchAtHead: boolean
  },
  hostedReview: WorkspaceCleanupHostedReviewEvidence | undefined
): WorkspaceCleanupMergeEvidence {
  if (!hostedReview) {
    return result.merge
  }
  const containsHead =
    hostedReview.state === 'merged' &&
    hostedReview.headSha?.trim().toLowerCase() === result.headOid.toLowerCase()
  return {
    ...result.merge,
    hostedReview,
    ...(hostedReview.state === 'merged'
      ? {
          mergedReview: {
            number: hostedReview.number,
            provider: hostedReview.provider,
            containsHead,
            ...(containsHead && result.merge.aheadOfDefault > 0 && result.branchAtHead
              ? { headOid: result.headOid }
              : {})
          }
        }
      : {})
  }
}

/** Revalidate the captured identity at every consumer; a relink or host move cannot inherit its proof. */
export function readWorkspaceCleanupHostedReview(
  worktree: ReviewWorktree,
  repo: ReviewRepo,
  evidence: WorkspaceCleanupHostedReviewEvidence | undefined
): WorkspaceCleanupHostedReviewEvidence | undefined {
  if (
    !evidence ||
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
    normalizeExecutionHostId(getWorktreeExecutionHostId(worktree, repo)) !==
      LOCAL_EXECUTION_HOST_ID ||
    evidence.repoId !== repo.id ||
    evidence.repoPath !== repo.path ||
    evidence.number !== worktree.linkedGiteaPR
  ) {
    return undefined
  }
  const attachments = getReadonlyWorkspaceAttachments(worktree).filter(
    (item) => item.provider === 'gitea' && item.type === 'pr' && item.number === evidence.number
  )
  return attachments.length > 0 &&
    attachments.every((item) => matchesWorkspaceCleanupHostedReview(item, repo, evidence))
    ? evidence
    : undefined
}

export function matchesWorkspaceCleanupHostedReview(
  attachment: WorkspaceAttachment,
  repo: ReviewRepo,
  evidence: WorkspaceCleanupHostedReviewEvidence
): boolean {
  if (
    attachment.provider !== evidence.provider ||
    attachment.type !== 'pr' ||
    attachment.number !== evidence.number ||
    (attachment.repoId !== undefined && attachment.repoId !== repo.id) ||
    attachment.taskSourceContext !== undefined
  ) {
    return false
  }
  const identity = getProvenWorkspaceReferenceIdentity({
    provider: evidence.provider,
    type: 'pr',
    number: evidence.number,
    url: evidence.url
  })
  // Require the same scheme as well as the proven host, port and repository path.
  return (
    identity !== undefined &&
    (attachment.url === undefined ||
      (getProvenWorkspaceReferenceIdentity(attachment) === identity &&
        new URL(attachment.url).protocol === new URL(evidence.url).protocol))
  )
}
