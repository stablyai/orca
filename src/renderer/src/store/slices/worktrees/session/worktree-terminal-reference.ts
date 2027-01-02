import type { Repo } from '#shared/repository/repo-types'
import { getRepoExecutionHostId, parseExecutionHostId } from '#shared/execution-host/execution-host'
import { getProviderRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { WorktreeSlice } from '../worktree-slice-contract'
import { branchName } from '@/lib/source-control/branches/branch-name'
import {
  getWorkspaceAttachmentObservedOrigin,
  resolveWorkspaceReferenceObservationOwner
} from '@/lib/workspace/attachments/workspace-attachment-observed-origin'
import { matchesWorkspaceReferenceUrl } from '@/lib/workspace/references/workspace-reference-details'
import { getWorkspaceAttachments } from '#shared/workspace-attachments/workspace-attachments'
import { getWorkspaceAttachmentKey } from '#shared/workspace-attachments/workspace-attachment-normalization'
import {
  getWorkspaceAttachmentOriginKey,
  mergeWorkspaceAttachmentOrigins
} from '#shared/workspace-attachments/workspace-attachment-origins'
import { isGitHubPRSuppressed } from '#shared/worktree/hosted-review/github-pr-suppression'
import type { WorkspaceAttachment, Worktree } from '#shared/worktree/types'
import { findKnownWorktreeById } from '../listing/detected-worktree-meta'
import { findRepoForHost } from '../../../repos/repo-host-identity'
import { readHostedReviewForRepo } from '@/lib/source-control/review/hosted-review-repo-read'
import { lookupGitHubWorkItemByOwnerRepoForSource } from '@/lib/work-items/github/github-work-item-source-lookup'
import { buildTaskSourceContextFromRepo } from '#shared/work-items/task-source-context'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import type { AppStoreGet } from '../../../types'

function terminalReviewSourceKey(repo: Repo | null | undefined): string {
  const host = repo && parseExecutionHostId(getRepoExecutionHostId(repo))
  return JSON.stringify([
    repo?.id,
    repo?.path,
    host?.id,
    repo?.connectionId,
    repo?.gitRemoteIdentity?.canonicalKey,
    repo?.ghAccount,
    getProviderRuntimeContextKey(null),
    host?.kind === 'runtime' ? getRuntimeEnvironmentRevision(host.environmentId) : null
  ])
}

export function createObserveTerminalGitHubPullRequestLink(
  get: AppStoreGet
): WorktreeSlice['observeTerminalGitHubPullRequestLink'] {
  const pending = new Set<string>()
  const confirmations = new PrioritySemaphore(3)
  return (worktreeId, link, context) => {
    const state = get()
    const owner = context
      ? resolveWorkspaceReferenceObservationOwner(state, worktreeId, context)
      : null
    const hostId = owner?.executionHostId ?? undefined
    const contextHostId = context?.kind === 'agent-session' ? undefined : context?.executionHostId
    if (context && (!hostId || (contextHostId && contextHostId !== hostId))) {
      return
    }
    const worktree = findKnownWorktreeById(state, worktreeId, hostId)
    if (
      !worktree ||
      worktree.isBare ||
      worktree.isArchived ||
      isGitHubPRSuppressed(worktree, link.number)
    ) {
      return
    }
    const repo = findRepoForHost(state.repos, worktree.repoId, {
      hostId: hostId ?? worktree.hostId,
      settings: state.settings
    })
    if (!repo || (repo.kind && repo.kind !== 'git')) {
      return
    }
    const sourceKey = terminalReviewSourceKey(repo)
    const originalBranch = worktree.branch
    const branch = branchName(originalBranch)
    const head = worktree.head
    const identityKey = worktree.identity?.key
    const pushBranch = worktree.pushTarget?.branchName
    let confirmedPushBranch: string | undefined
    const origin = context
      ? getWorkspaceAttachmentObservedOrigin(state, worktreeId, context, hostId)
      : undefined
    if (context && !origin) {
      return
    }
    const contextIsCurrent = (): boolean => {
      if (!context) {
        return true
      }
      const latest = get()
      const latestOwner = resolveWorkspaceReferenceObservationOwner(latest, worktreeId, context)
      const latestOrigin = getWorkspaceAttachmentObservedOrigin(latest, worktreeId, context, hostId)
      return (
        latestOwner?.executionHostId === hostId &&
        Boolean(
          latestOrigin &&
          origin &&
          getWorkspaceAttachmentOriginKey(latestOrigin) === getWorkspaceAttachmentOriginKey(origin)
        )
      )
    }
    const linked = getWorkspaceAttachments(worktree).find(
      (item) =>
        item.provider === 'github' &&
        item.type === 'pr' &&
        item.number === link.number &&
        matchesWorkspaceReferenceUrl(item, link.url)
    )
    const wasLinked = Boolean(linked)
    const requestKey = JSON.stringify([
      hostId,
      worktreeId,
      link.url,
      sourceKey,
      identityKey,
      head,
      originalBranch,
      origin && getWorkspaceAttachmentOriginKey(origin)
    ])
    if (pending.has(requestKey)) {
      return
    }
    const stillEligible = (current: Worktree | undefined): boolean =>
      Boolean(
        current &&
        contextIsCurrent() &&
        !current.isArchived &&
        !current.isBare &&
        current.identity?.key === identityKey &&
        current.head === head &&
        terminalReviewSourceKey(
          findRepoForHost(get().repos, current.repoId, {
            hostId: hostId ?? current.hostId,
            settings: get().settings
          })
        ) === sourceKey &&
        current.branch === originalBranch &&
        (!confirmedPushBranch || current.pushTarget?.branchName === confirmedPushBranch) &&
        !isGitHubPRSuppressed(current, link.number)
      )
    const observationIsCurrent = (): boolean =>
      stillEligible(findKnownWorktreeById(get(), worktreeId, hostId))
    const persist = async (): Promise<void> => {
      const current = findKnownWorktreeById(get(), worktreeId, hostId)
      if (!stillEligible(current)) {
        return
      }
      const items = getWorkspaceAttachments(current)
      const prior = items.find(
        (item) =>
          item.provider === 'github' &&
          item.type === 'pr' &&
          item.number === link.number &&
          matchesWorkspaceReferenceUrl(item, link.url)
      )
      if (wasLinked && !prior) {
        return
      }
      if (!origin && prior) {
        return
      }
      const attachment: WorkspaceAttachment = {
        ...(prior ?? { provider: 'github', type: 'pr', number: link.number }),
        ...(origin
          ? {
              url: prior?.url ?? link.url,
              origins: mergeWorkspaceAttachmentOrigins(prior?.origins, [origin])
            }
          : {})
      }
      if (prior && JSON.stringify(prior) === JSON.stringify(attachment)) {
        return
      }
      const linkedItems = prior
        ? items.map((item) =>
            getWorkspaceAttachmentKey(item) === getWorkspaceAttachmentKey(prior) ? attachment : item
          )
        : [...items, attachment]
      // A new link was just confirmed against this branch.
      const reviewBranch = prior ? undefined : branch
      await get().updateWorktreeMeta(
        worktreeId,
        { linkedItems },
        { executionHostId: hostId, shouldApply: stillEligible, reviewBranch }
      )
    }
    if (linked?.url && origin) {
      pending.add(requestKey)
      void persist()
        .catch((error) => console.warn('Could not record reference terminal', error))
        .finally(() => pending.delete(requestKey))
      return
    }
    pending.add(requestKey)
    const confirm = async (): Promise<boolean> => {
      if (!wasLinked) {
        const exact = await lookupGitHubWorkItemByOwnerRepoForSource({
          repoPath: repo.path,
          repoId: repo.id,
          sourceContext: buildTaskSourceContextFromRepo({
            provider: 'github',
            projectId: repo.id,
            repo
          }),
          owner: link.slug.owner,
          repo: link.slug.repo,
          host: new URL(link.url).hostname,
          number: link.number,
          type: 'pr'
        }).catch(() => null)
        if (!observationIsCurrent()) {
          return false
        }
        if (exact) {
          const headBranch = exact.branchName?.trim()
          const headMatches = headBranch === branch || headBranch === pushBranch
          if (
            exact.type !== 'pr' ||
            exact.number !== link.number ||
            exact.url !== link.url ||
            (headBranch && !headMatches) ||
            (exact.headSha && exact.headSha !== head)
          ) {
            return false
          }
          if (headBranch && exact.headSha && head) {
            confirmedPushBranch = headBranch === branch ? undefined : headBranch
            return true
          }
        }
      }
      // Older hosts may omit exact head evidence; retain their branch-confirmation path.
      const pr = await readHostedReviewForRepo(repo, {
        branch,
        force: true,
        active: true,
        currentHeadOid: head,
        linkedGitHubPR: wasLinked ? link.number : null,
        linkedGitLabMR: null,
        linkedBitbucketPR: null,
        linkedAzureDevOpsPR: null,
        linkedGiteaPR: null
      })
      return (
        observationIsCurrent() &&
        pr?.provider === 'github' &&
        pr.number === link.number &&
        pr.url === link.url
      )
    }
    const confirmWhenAdmitted = async (): Promise<void> => {
      if (!observationIsCurrent()) {
        return
      }
      const release = await confirmations.acquire(0)
      try {
        if (observationIsCurrent() && (await confirm())) {
          await persist()
        }
      } finally {
        // Native reads keep their permit until settlement, even if their pane disappears.
        release()
      }
    }
    void confirmWhenAdmitted()
      .catch((error) => console.warn('Could not confirm terminal reference', error))
      .finally(() => pending.delete(requestKey))
  }
}
