import { runtimeTargetForWorktreeOwner } from '../listing/worktree-owner-target'
import type { Worktree } from '#shared/worktree/types'
import { normalizeWorkspaceAttachmentUpdate } from '#shared/workspace-attachments/workspace-attachments'
import type { WorktreeSlice } from '../worktree-slice-contract'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { deriveGitIdentityDisplayName } from './detached-head-display-name'
import {
  hostedReviewClearUpdates,
  savedHostedReviewOwner,
  type HostedReviewClearUpdates
} from '#shared/worktree/hosted-review/hosted-review-branch-ownership'
import { observeDetachedHostedReviewOwner } from './detached-hosted-review-owners'
import {
  applyHostedReviewLinkClear,
  getHostedReviewLinkMutationGeneration,
  getHostedReviewLinkUpdates,
  hostedReviewLinkClearTombstonesByCopy,
  hostedReviewLinksAreCleared,
  rememberHostedReviewLinkClear,
  resolveHostedReviewLinkWorktreeId
} from './hosted-review-link-mutation'
import {
  canonicalHostedReviewBranchIdentity,
  CLEARED_HOSTED_REVIEW_LINK_UPDATES
} from '#shared/worktree/hosted-review/hosted-review-links'
import {
  reviewClearTombstoneKey,
  worktreeCopyOwnerKey,
  type WorktreeCopyClear
} from './worktree-copy-review-clear'
import { isReviewLinkPersistencePending, persistWorktreeMeta } from './worktree-meta-persist'
import { withRepoHostOwnership } from '../listing/worktree-host-ownership'
import { lastAppliedWorktreeScan, watchWorktreeScans } from '../listing/worktree-refresh-result'
import { getRepoRegistrationHostIds } from '#shared/repository/repo-host-identity'
import { isRuntimeSelectorNotFoundError } from '../listing/runtime-worktree-rpc-errors'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { worktreeGitRows } from '@/lib/workspace/ownership/worktree-git-rows'
import { selectDetectedWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'
import type { AppStoreGet, AppStoreSet } from '../../../types'

/** The one host registering `repoId`, which its listings stamp rows with; else undefined. */
function soleRegistrationHostId(
  repos: Parameters<typeof getRepoRegistrationHostIds>[0],
  repoId: string
): ExecutionHostId | undefined {
  const hosts = getRepoRegistrationHostIds(repos, repoId)
  return hosts.size === 1 ? [...hosts][0] : undefined
}

export function createUpdateWorktreeGitIdentity(
  set: AppStoreSet,
  get: AppStoreGet
): WorktreeSlice['updateWorktreeGitIdentity'] {
  const rereads = new Map<string, Promise<boolean>>()
  const failedRereads = new Map<string, { lastScan: number; stopWatching: () => void }>()
  /** The branch Git last reported for each workspace copy whose re-read is running. */
  const branchesDuringReread = new Map<string, string | null>()

  const copyHostId = (
    row: Worktree,
    ownerHostId: ExecutionHostId | null
  ): ExecutionHostId | undefined => {
    // A paired server lists its SSH workspaces itself, so its listing is the one to ask for.
    const pairedServerId = row.runtimeOwnerEnvironmentId?.trim()
    return pairedServerId
      ? toRuntimeExecutionHostId(pairedServerId)
      : (ownerHostId ?? row.hostId ?? soleRegistrationHostId(get().repos, row.repoId))
  }

  /** A switch made while Orca was closed shows only as a saved owner that is not checked out. */
  const clearAfterUnseenSwitch = (
    worktreeId: string,
    branch: string,
    ownerHostId: ExecutionHostId | null
  ): void => {
    const readStaleRow = (): Worktree | null => {
      const { row } = worktreeGitRows(get(), worktreeId, ownerHostId)
      return row?.branch === branch &&
        hostedReviewClearUpdates(savedHostedReviewOwner(row), branch, row) !== null
        ? row
        : null
    }
    const staleRow = readStaleRow()
    if (!staleRow) {
      return
    }
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    const hostId = copyHostId(staleRow, ownerHostId)
    if (!hostId) {
      return
    }
    const key = `${hostId}\0${repoId}`
    const failed = failedRereads.get(key)
    if (failed) {
      // Status polls repeat the same evidence; only a newer real listing is worth another re-read.
      if (lastAppliedWorktreeScan(repoId, hostId) === failed.lastScan) {
        return
      }
      failed.stopWatching()
      failedRereads.delete(key)
    }
    // One listing covers every stale workspace of the repo.
    let reread = rereads.get(key)
    if (!reread) {
      // Another window or device may have linked a new review since this row was read.
      reread = Promise.resolve()
        .then(() =>
          get().fetchWorktrees(repoId, {
            forceFresh: true,
            executionHostId: hostId
          })
        )
        .then((listed) => {
          rereads.delete(key)
          if (!listed) {
            const stopWatching = watchWorktreeScans(repoId, hostId)
            const lastScan = lastAppliedWorktreeScan(repoId, hostId)
            failedRereads.set(key, { lastScan, stopWatching })
          }
          return listed
        })
      rereads.set(key, reread)
    }
    const copyKey = `${hostId}\0${worktreeId}`
    branchesDuringReread.set(copyKey, branch)
    void reread.then((listed) => {
      // The listing can be older than a switch back to the review's branch.
      if (branchesDuringReread.get(copyKey) !== branch) {
        return
      }
      branchesDuringReread.delete(copyKey)
      if (listed && readStaleRow()) {
        update(worktreeId, { branch }, ownerHostId, true)
      }
    })
  }

  const update = (
    worktreeId: string,
    identity: { head?: string; branch?: string | null },
    ownerHostId: ExecutionHostId | null,
    savedOwnerIsStale: boolean
  ): void => {
    let shouldPersistHostedReviewClear = false
    let clearedBranch: string | null = null
    let clearedCopy: WorktreeCopyClear | undefined
    let clearedOnTwin = false
    let clearGeneration = getHostedReviewLinkMutationGeneration(worktreeId)
    let clearUpdates: HostedReviewClearUpdates = CLEARED_HOSTED_REVIEW_LINK_UPDATES
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    const nextHeadFor = (worktree: Worktree): string => identity.head ?? worktree.head
    const nextBranchFor = (worktree: Worktree): string =>
      identity.branch === null ? '' : (identity.branch ?? worktree.branch)
    const targets = worktreeGitRows(get(), worktreeId, ownerHostId)
    const worktree = targets.row
    if (!worktree) {
      return
    }
    const identityChanged = (row: Worktree): boolean =>
      nextHeadFor(row) !== row.head || nextBranchFor(row) !== row.branch
    const changed = savedOwnerIsStale || identityChanged(worktree)
    if (!changed && (!targets.detectedRow || !identityChanged(targets.detectedRow))) {
      return
    }

    set((s) => {
      const detected = selectDetectedWorktreesByRepo(s)?.[repoId]
      const mirrorDetected = (patch: <T extends Worktree>(row: T) => T) =>
        detected && targets.detectedRow
          ? {
              detectedWorktreesByRepo: replaceRecordEntries(selectDetectedWorktreesByRepo(s), [
                [
                  repoId,
                  {
                    ...detected,
                    worktrees: detected.worktrees.map((row) =>
                      row === targets.detectedRow ? patch(row) : row
                    )
                  }
                ]
              ])
            }
          : {}
      // A late detected listing must not replay a visible branch transition or clear a newer review.
      if (!changed) {
        return mirrorDetected((row) => ({
          ...row,
          head: worktree.head,
          branch: worktree.branch,
          displayName: worktree.displayName,
          ...normalizeWorkspaceAttachmentUpdate(row, getHostedReviewLinkUpdates(worktree))
        }))
      }
      const nextHead = nextHeadFor(worktree)
      const nextBranch = nextBranchFor(worktree)
      // Why the copy: a same-path twin shares the id, so every guard and clear names this row.
      // Keyed by the stamp the next listing gives the row, so legacy or partial stamps still match.
      // Only missing parts are filled in; a row's own host or publishing server is never replaced.
      const stampHostId = soleRegistrationHostId(s.repos, worktree.repoId) ?? ownerHostId
      const listingStamp = stampHostId ? withRepoHostOwnership(worktree, stampHostId) : worktree
      const stampedHostId = worktree.hostId ?? listingStamp.hostId
      // Provenance only distinguishes SSH copies; local listings never carry it.
      const stamped = {
        hostId: stampedHostId,
        runtimeOwnerEnvironmentId:
          worktree.runtimeOwnerEnvironmentId ??
          (parseExecutionHostId(stampedHostId)?.kind === 'ssh'
            ? listingStamp.runtimeOwnerEnvironmentId
            : undefined)
      }
      const copy = {
        owner: worktreeCopyOwnerKey(stamped),
        rowOwner: worktreeCopyOwnerKey(worktree),
        hostId: worktree.hostId
      }
      // An unverified row's branch may predate the links it was joined with, so it owns none of them.
      const owner = savedOwnerIsStale
        ? savedHostedReviewOwner(worktree)
        : worktree.unverified
          ? undefined
          : observeDetachedHostedReviewOwner(worktreeId, copy.owner, worktree, nextBranch)
      const clear = hostedReviewClearUpdates(owner, nextBranch, worktree)
      if (clear) {
        shouldPersistHostedReviewClear = true
        clearedBranch = nextBranch
        clearedCopy = copy
        clearedOnTwin = targets.isTwin
        clearGeneration = getHostedReviewLinkMutationGeneration(worktreeId)
        clearUpdates = clear
        rememberHostedReviewLinkClear(
          worktreeId,
          nextBranch,
          clearGeneration,
          nextHead,
          copy,
          clearUpdates
        )
      } else if (nextBranch !== '') {
        const tombstoneKey = reviewClearTombstoneKey(worktreeId, copy.owner)
        const tombstone = hostedReviewLinkClearTombstonesByCopy.get(tombstoneKey)
        if (tombstone) {
          clearedCopy = copy
          clearedOnTwin = targets.isTwin
          const nextBranchIdentity = canonicalHostedReviewBranchIdentity(nextBranch)
          hostedReviewLinkClearTombstonesByCopy.set(tombstoneKey, {
            ...tombstone,
            branch: nextBranch,
            branchIdentity: nextBranchIdentity,
            head: nextHead
          })
          // Why attached only: a detached observation never proves the cleared review moved on.
          if (nextBranchIdentity !== tombstone.branchIdentity) {
            shouldPersistHostedReviewClear = true
            clearedBranch = nextBranch
            clearGeneration = tombstone.generation
            clearUpdates = tombstone.updates
          }
        }
      }
      // Mirror the same copy in both catalogs without processing the branch transition twice.
      const displayName = deriveGitIdentityDisplayName(
        worktree,
        worktreeId,
        nextBranch,
        identity.branch
      )
      const patch = <T extends Worktree>(row: T): T => ({
        ...row,
        head: nextHead,
        branch: nextBranch,
        displayName,
        ...(clear ? normalizeWorkspaceAttachmentUpdate(row, clear) : {})
      })
      const current = s.worktreesByRepo[repoId]
      const visible = current?.includes(worktree)
      return {
        ...(visible && {
          worktreesByRepo: replaceRecordEntries(s.worktreesByRepo, [
            [repoId, current.map((row) => (row === worktree ? patch(row) : row))]
          ]),
          sortEpoch: s.sortEpoch + 1
        }),
        ...mirrorDetected(patch)
      }
    })
    if (!shouldPersistHostedReviewClear || clearedBranch === null) {
      return
    }
    const clearCopy = clearedCopy
    if (!clearCopy) {
      return
    }
    // Why: for a twin every read, clear and save below stays on the copy this answer patched.
    const ownerForTwin = clearedOnTwin ? (ownerHostId ?? undefined) : undefined
    const readRow = (id: string) => get().getKnownWorktreeById(id, ownerForTwin)
    const persistTo = (id: string) => runtimeTargetForWorktreeOwner(get(), id, ownerForTwin)
    // Why both: main matches an unstamped local twin by the answering host, not the row stamp.
    const persistHostId = ownerHostId ?? clearCopy.hostId

    void Promise.resolve()
      .then(async () => {
        let currentWorktreeId = resolveHostedReviewLinkWorktreeId(worktreeId)
        const persistedWorktreeIds = new Set<string>()
        while (true) {
          currentWorktreeId = resolveHostedReviewLinkWorktreeId(currentWorktreeId)
          if (persistedWorktreeIds.has(currentWorktreeId)) {
            return
          }
          persistedWorktreeIds.add(currentWorktreeId)
          let current = readRow(currentWorktreeId)
          if (
            !current ||
            current.branch !== clearedBranch ||
            getHostedReviewLinkMutationGeneration(currentWorktreeId) !== clearGeneration ||
            // That save replaces the cleared review, and this one could remove the new link.
            isReviewLinkPersistencePending(currentWorktreeId, persistHostId)
          ) {
            return
          }
          if (!hostedReviewLinksAreCleared(current as Worktree, clearUpdates)) {
            // Why: a refetch can rehydrate stale linked-review metadata before this async clear starts; clear it again.
            applyHostedReviewLinkClear(set, currentWorktreeId, clearCopy, clearUpdates)
            current = readRow(currentWorktreeId)
            if (!current || current.branch !== clearedBranch) {
              return
            }
          }
          await persistWorktreeMeta(
            persistTo(currentWorktreeId),
            currentWorktreeId,
            clearUpdates,
            persistHostId
          )
          const migratedWorktreeId = resolveHostedReviewLinkWorktreeId(currentWorktreeId)
          if (migratedWorktreeId === currentWorktreeId) {
            break
          }
          // Why: worktree creation can migrate ids mid-IPC; persist the clear under the new durable id too.
          currentWorktreeId = migratedWorktreeId
        }
        const latest = readRow(currentWorktreeId)
        if (
          !latest ||
          latest.branch !== clearedBranch ||
          hostedReviewLinksAreCleared(latest as Worktree, clearUpdates)
        ) {
          return
        }
        if (getHostedReviewLinkMutationGeneration(currentWorktreeId) !== clearGeneration) {
          // Why: a delayed branch-switch clear must not win over a newer manual relink.
          await persistWorktreeMeta(
            persistTo(currentWorktreeId),
            currentWorktreeId,
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a visible or detected row; both carry every review-link field read here.
            getHostedReviewLinkUpdates(latest as Worktree),
            persistHostId
          )
          return
        }
        // Why: a refetch can rehydrate old metadata before the branch-switch clear reaches disk; don't write the stale link back.
        applyHostedReviewLinkClear(set, currentWorktreeId, clearCopy, clearUpdates)
      })
      .catch((err) => {
        if (isRuntimeSelectorNotFoundError(err)) {
          void get().fetchWorktrees(
            getRepoIdFromWorktreeId(resolveHostedReviewLinkWorktreeId(worktreeId))
          )
          return
        }
        console.error('Failed to persist branch-scoped review link clear:', err)
      })
  }

  return (worktreeId, identity, ownerHostId) => {
    if (identity.branch !== undefined && branchesDuringReread.size > 0) {
      const { row } = worktreeGitRows(get(), worktreeId, ownerHostId)
      const copyKey = row && `${copyHostId(row, ownerHostId)}\0${worktreeId}`
      if (copyKey && branchesDuringReread.has(copyKey)) {
        branchesDuringReread.set(copyKey, identity.branch)
      }
    }
    update(worktreeId, identity, ownerHostId, false)
    if (identity.branch) {
      clearAfterUnseenSwitch(worktreeId, identity.branch, ownerHostId)
    }
  }
}
