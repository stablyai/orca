import {
  hasExplicitWorkspaceReviewSelection,
  getWorkspaceReviewPersistenceUpdates,
  getWorkspaceReviewRefreshHints
} from './workspace-attachment-review-selection'
import {
  getWorkspaceAttachments,
  normalizeWorkspaceAttachmentUpdate
} from '../../../../../../shared/workspace-attachments/workspace-attachments'
import { translate } from '@/i18n/i18n'
import { isPositiveHostedReviewNumber } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import {
  findKnownWorktreeById,
  getFolderWorkspaceMetaUpdates
} from '../listing/detected-worktree-meta'
import {
  bumpHostedReviewLinkMutationGeneration,
  hasHostedReviewLinkUpdates
} from './hosted-review-link-mutation'
import { resolveGitHubReviewPushTarget } from './hosted-review-push-target'
import { persistWorktreeMeta, relocateWorktreeStatus } from './worktree-meta-persist'
import { DEFAULT_WORKSPACE_STATUS_ID } from '#shared/workspace/status/workspace-statuses'
import { buildWorktreeMetaStateUpdate } from './worktree-meta-state-update'
import {
  branchNameOf,
  planWorktreeMetaUpdate,
  type WorktreeMetaUpdatePlan
} from './worktree-meta-update-plan'
import { withPendingSidebarRowWrites } from '@/store/workspaces/sidebar-feed/sidebar-pending-layer'
import { isRuntimeSelectorNotFoundError } from '../listing/runtime-worktree-rpc-errors'
import { runtimeTargetForWorktreeOwner } from '../listing/worktree-owner-target'
import {
  runtimeTargetForWorkspaceOwner,
  type WorkspaceOwnerRef
} from '@/lib/workspace/ownership/resolve-owner'
import { hasUniqueIndexedRepositoryHost } from '@/lib/workspace/ownership/repository-owner-index'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { AppState, AppStoreGet, AppStoreSet } from '../../../types'

export function createUpdateWorktreeMeta(
  set: AppStoreSet,
  get: AppStoreGet
): WorktreeSlice['updateWorktreeMeta'] {
  const update: WorktreeSlice['updateWorktreeMeta'] = async (worktreeId, updates, options) => {
    const shouldApply = options?.shouldApply
    const existingWorktree = findKnownWorktreeById(get(), worktreeId, options?.executionHostId)
    const executionHostId =
      options?.executionHostId ??
      existingWorktree?.hostId ??
      (get().settings?.activeRuntimeEnvironmentId ? undefined : 'local')
    if (shouldApply && !shouldApply(existingWorktree)) {
      return { ok: true }
    }
    const mutation = withAttachmentBase(updates, existingWorktree)
    const guardedStatus =
      shouldApply && Object.keys(updates).length === 1 ? mutation.workspaceStatus : undefined
    const workspaceScope = parseWorkspaceKey(worktreeId)
    if (workspaceScope?.type === 'folder') {
      return updateFolderMeta(
        get,
        workspaceScope.folderWorkspaceId,
        mutation,
        executionHostId,
        guardedStatus ? existingWorktree?.workspaceStatus : undefined
      )
    }
    const lookup = linkedPullRequestLookup(get(), existingWorktree, mutation, {
      workspaceId: worktreeId,
      ...(executionHostId ? { hostId: executionHostId } : {})
    })
    const linkedPullRequest = lookup && {
      prNumber: lookup.prNumber,
      branch: branchNameOf(lookup.worktree),
      pushTarget: await resolveGitHubReviewPushTarget(
        lookup.owner,
        lookup.worktree.repoId,
        lookup.prNumber
      )
    }
    const worktree = get().getKnownWorktreeById(worktreeId, executionHostId)
    if (shouldApply && !shouldApply(worktree)) {
      return { ok: true }
    }
    const plan = planWorktreeMetaUpdate({
      worktree,
      mutation,
      linkedPullRequest,
      repos: get().repos,
      now: Date.now()
    })

    // A retry must still see the original column until the guarded relocation succeeds.
    const showOnlyOnceSaved =
      guardedStatus ||
      (mutation.firstAgentMessageRenameError === null && mutation.displayName === undefined)
    let didApply = false
    const applyPlan = (s: AppState) => {
      if (shouldApply && !shouldApply(findKnownWorktreeById(s, worktreeId, executionHostId))) {
        return s
      }
      didApply = true
      return buildWorktreeMetaStateUpdate(s, { worktreeId, executionHostId, ...plan })
    }
    if (!showOnlyOnceSaved) {
      set(applyPlan)
      if (shouldApply && !didApply) {
        return { ok: true }
      }
    }
    if (hasHostedReviewLinkUpdates(plan.updates)) {
      bumpHostedReviewLinkMutationGeneration(worktreeId, worktree)
    }

    try {
      const target = runtimeTargetForWorktreeOwner(get(), worktreeId, executionHostId)
      if (guardedStatus && worktree) {
        const from = worktree.workspaceStatus ?? DEFAULT_WORKSPACE_STATUS_ID
        if (from === guardedStatus) {
          return { ok: true }
        }
        const saved = await relocateWorktreeStatus(
          target,
          worktreeId,
          executionHostId,
          worktree.identity?.key,
          {
            from,
            to: guardedStatus,
            instanceId: worktree.instanceId
          }
        )
        if (saved && saved.instanceId !== worktree.instanceId) {
          await get().fetchWorktrees(getRepoIdFromWorktreeId(worktreeId), {
            executionHostId,
            forceFresh: true
          })
          return { ok: true }
        }
        if (!saved || (saved.workspaceStatus ?? DEFAULT_WORKSPACE_STATUS_ID) === from) {
          throw new Error('Workspace status relocation was not applied')
        }
        plan.updates.workspaceStatus = saved.workspaceStatus ?? DEFAULT_WORKSPACE_STATUS_ID
      } else {
        await persistWorktreeMeta(
          target,
          worktreeId,
          getWorkspaceReviewPersistenceUpdates(mutation, plan.updates),
          executionHostId ?? existingWorktree?.hostId,
          worktree?.identity?.key
        )
      }
      if (showOnlyOnceSaved) {
        set(applyPlan)
      }
      if (!options?.suppressHostedReviewRefresh) {
        refreshHostedReview(get, plan, worktree)
      }
    } catch (err) {
      if (isRuntimeSelectorNotFoundError(err)) {
        const repoId = getRepoIdFromWorktreeId(worktreeId)
        if (guardedStatus) {
          await get().fetchWorktrees(repoId, { executionHostId, forceFresh: true })
        } else {
          void get().fetchWorktrees(repoId)
        }
        return {
          ok: false,
          error: translate(
            'auto.store.slices.worktrees.c6cf133786',
            'This workspace is no longer available.'
          )
        }
      }
      console.error('Failed to update worktree meta:', err)
      if (!guardedStatus) {
        void get().fetchWorktrees(getRepoIdFromWorktreeId(worktreeId))
      }
      return { ok: false, error: errorMessage(err) }
    }
    return { ok: true }
  }
  // A conditional write may not apply, so only an unconditional one shows ahead of main.
  return (worktreeId, updates, options) =>
    options?.shouldApply
      ? update(worktreeId, updates, options)
      : withPendingSidebarRowWrites(
          () => [
            {
              worktreeId,
              updates,
              executionHostId:
                options?.executionHostId ?? findKnownWorktreeById(get(), worktreeId)?.hostId
            }
          ],
          () => update(worktreeId, updates, options)
        )
}

type WorktreeMetaMutation = Parameters<WorktreeSlice['updateWorktreeMeta']>[1]

/** Records the attachments an edit started from, so the host can merge it with other edits. */
function withAttachmentBase(
  updates: WorktreeMetaMutation,
  worktree: Worktree | undefined
): WorktreeMetaMutation {
  return updates.linkedItems === undefined
    ? updates
    : {
        ...updates,
        linkedItems: updates.linkedItems,
        linkedItemsBase: updates.linkedItemsBase ?? getWorkspaceAttachments(worktree),
        linkedItemsSelectionChanged:
          updates.linkedItemsSelectionChanged ?? hasExplicitWorkspaceReviewSelection(updates)
      }
}

async function updateFolderMeta(
  get: AppStoreGet,
  folderWorkspaceId: string,
  mutation: WorktreeMetaMutation,
  executionHostId: ExecutionHostId | undefined,
  previousStatus?: string
): ReturnType<WorktreeSlice['updateWorktreeMeta']> {
  const folderUpdates = getFolderWorkspaceMetaUpdates(mutation)
  if (Object.keys(folderUpdates).length === 0) {
    return { ok: true }
  }
  try {
    // Rejected folder updates revert optimistic state; report failure or the dialog closes on an undone save.
    const updated = await get().updateFolderWorkspace(folderWorkspaceId, folderUpdates, {
      executionHostId,
      previousStatus
    })
    return updated
      ? { ok: true }
      : {
          ok: false,
          error: translate(
            'auto.store.slices.worktrees.a17f4d2e93',
            'Could not update this workspace.'
          )
        }
  } catch (err) {
    console.error('Failed to update folder workspace meta:', err)
    return { ok: false, error: errorMessage(err) }
  }
}

/** Manual PR linking supplies only the number; the head branch must be looked up so Push targets it. */
function linkedPullRequestLookup(
  state: AppState,
  worktree: Worktree | undefined,
  mutation: WorktreeMetaMutation,
  workspace: WorkspaceOwnerRef
): { owner: RuntimeClientTarget; worktree: Worktree; prNumber: number } | null {
  const requested = normalizeWorkspaceAttachmentUpdate(worktree, mutation)
  if (
    !worktree ||
    worktree.pushTarget ||
    requested.pushTarget !== undefined ||
    !isPositiveHostedReviewNumber(requested.linkedPR)
  ) {
    return null
  }
  // Why: an ambiguous owner must not throw past the update's { ok, error } contract — skip the lookup instead.
  const owner = runtimeTargetForWorkspaceOwner(state, workspace)
  return owner && { owner, worktree, prNumber: requested.linkedPR }
}

function refreshHostedReview(
  get: AppStoreGet,
  { updates, reviewRepo, reviewBranch }: WorktreeMetaUpdatePlan,
  worktree: Worktree | undefined
): void {
  if (!reviewRepo || !reviewBranch) {
    return
  }
  const repoOwnerExecutionHostId = getRepoExecutionHostId(reviewRepo)
  const state = get()
  if (
    !hasUniqueIndexedRepositoryHost(state.repos, reviewRepo.id, repoOwnerExecutionHostId) ||
    typeof state.fetchHostedReviewForBranch !== 'function'
  ) {
    return
  }
  // Why: refetch against post-update links so a cache entry from the previous provider link can't keep showing the removed review.
  void state.fetchHostedReviewForBranch(reviewRepo.path, reviewBranch, {
    repoId: reviewRepo.id,
    repoOwnerExecutionHostId,
    ...getWorkspaceReviewRefreshHints(updates, worktree),
    currentHeadOid: worktree?.head ?? null,
    force: true
  })
}
