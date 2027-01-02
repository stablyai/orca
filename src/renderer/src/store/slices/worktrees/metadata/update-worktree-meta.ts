import {
  hasExplicitWorkspaceReviewSelection,
  getWorkspaceReviewPersistenceUpdates,
  getWorkspaceReviewRefreshHints
} from './workspace-attachment-review-selection'
import {
  getWorkspaceAttachments,
  normalizeWorkspaceAttachmentUpdate
} from '#shared/workspace-attachments/workspace-attachments'
import { translate } from '@/i18n/i18n'
import { isPositiveHostedReviewNumber } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import {
  findKnownWorktreeById,
  getFolderWorkspaceMetaUpdates
} from '../listing/detected-worktree-meta'
import {
  bumpHostedReviewLinkMutationGeneration,
  hasHostedReviewLinkUpdates
} from './hosted-review-link-mutation'
import { linksReviewByHand, showCheckedOutBranch } from './hand-linked-review-branch'
import { resolveGitHubReviewPushTarget } from './hosted-review-push-target'
import { beginRowWrite, endRowWrite, failRowWrite } from './unsaved-row-writes'
import { persistWorktreeMeta } from './worktree-meta-persist'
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
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { errorMessage } from '#shared/errors/error-message'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { Worktree } from '#shared/worktree/types'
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
    const workspaceScope = parseWorkspaceKey(worktreeId)
    if (workspaceScope?.type === 'folder') {
      return updateFolderMeta(get, workspaceScope.folderWorkspaceId, mutation, executionHostId)
    }
    let linkedOnBranch: string | null | undefined = options?.reviewBranch
    if (!linkedOnBranch && existingWorktree && linksReviewByHand(existingWorktree, mutation)) {
      linkedOnBranch = await showCheckedOutBranch(get, existingWorktree, executionHostId)
    }
    // A replaced target, or one for a branch only the paired computer can name, is restored after the save.
    const deferred = existingWorktree?.pushTarget || linkedOnBranch === null
    const current = deferred ? undefined : findKnownWorktreeById(get(), worktreeId, executionHostId)
    const lookup = linkedPullRequestLookup(get(), current, mutation, {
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
    // Another workspace can have taken this path during the reads above.
    if (existingWorktree?.instanceId && worktree?.instanceId !== existingWorktree.instanceId) {
      return noLongerAvailable(get, worktreeId)
    }
    const plan = planWorktreeMetaUpdate({
      worktree,
      mutation,
      linkedPullRequest,
      linkedOnBranch,
      repos: get().repos,
      now: Date.now()
    })

    // A failed save must leave the error visible even when the recovery fetch also fails.
    const showOnlyOnceSaved =
      mutation.firstAgentMessageRenameError === null && mutation.displayName === undefined
    let didApply = false
    const applyPlan = (s: AppState) => {
      if (shouldApply && !shouldApply(findKnownWorktreeById(s, worktreeId, executionHostId))) {
        return s
      }
      didApply = true
      return buildWorktreeMetaStateUpdate(s, { worktreeId, executionHostId, ...plan })
    }
    const before = get()
    if (!showOnlyOnceSaved) {
      set(applyPlan)
      if (shouldApply && !didApply) {
        return { ok: true }
      }
    }
    if (hasHostedReviewLinkUpdates(plan.updates)) {
      bumpHostedReviewLinkMutationGeneration(worktreeId, worktree)
    }
    const rowWrite = shouldApply
      ? null
      : beginRowWrite(before, { worktreeId, updates: plan.updates, executionHostId })

    try {
      await persistWorktreeMeta(
        runtimeTargetForWorktreeOwner(get(), worktreeId, executionHostId),
        worktreeId,
        getWorkspaceReviewPersistenceUpdates(mutation, plan.updates),
        executionHostId ?? existingWorktree?.hostId,
        worktree?.identity?.key,
        linkedOnBranch
      )
      endRowWrite(rowWrite, true)
      if (showOnlyOnceSaved) {
        set(applyPlan)
      }
      if (!options?.suppressHostedReviewRefresh) {
        refreshHostedReview(get, plan, worktree)
      }
    } catch (err) {
      if (isRuntimeSelectorNotFoundError(err)) {
        endRowWrite(rowWrite, false)
        return noLongerAvailable(get, worktreeId)
      }
      console.error('Failed to update worktree meta:', err)
      // The refetch can fail too; it runs after the undo to show a write that landed despite an error.
      const undo = failRowWrite(get(), rowWrite)
      if (undo) {
        set((s) => buildWorktreeMetaStateUpdate(s, undo))
      }
      void get().fetchWorktrees(getRepoIdFromWorktreeId(worktreeId))
      // Report failure so callers do not close on an undone save.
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

function noLongerAvailable(get: AppStoreGet, worktreeId: string) {
  void get().fetchWorktrees(getRepoIdFromWorktreeId(worktreeId))
  return {
    ok: false as const,
    error: translate(
      'auto.store.slices.worktrees.c6cf133786',
      'This workspace is no longer available.'
    )
  }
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
  executionHostId: ExecutionHostId | undefined
): ReturnType<WorktreeSlice['updateWorktreeMeta']> {
  const folderUpdates = getFolderWorkspaceMetaUpdates(mutation)
  if (Object.keys(folderUpdates).length === 0) {
    return { ok: true }
  }
  try {
    // Rejected folder updates revert optimistic state; report failure or the dialog closes on an undone save.
    const updated = await get().updateFolderWorkspace(folderWorkspaceId, folderUpdates, {
      executionHostId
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
