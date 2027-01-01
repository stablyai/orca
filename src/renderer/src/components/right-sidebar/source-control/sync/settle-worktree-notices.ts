import { getRuntimeGitHistory } from '@/runtime/source-control/git/runtime-git-status-client'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type {
  GitStatusResult,
  GitUpstreamStatus
} from '../../../../../../shared/git/status/git-status-types'
import { branchName } from '@/lib/source-control/branches/branch-name'
import { beginRemoteMutationUpstreamRefresh } from '@/store/slices/editor/git/git-status-refresh-ordering'
import { historyHoldsSentCommit, sentCommitIsDone, type SentCommit } from '../commit/sent-commit'
import {
  findWorktreeOperationStore,
  writeSentCommit,
  writeWorktreeCommitDraft,
  type WorktreeOperationStore
} from '../panel/worktree-operation-store'
import type { SourceControlActionError } from './action-error'
import { remoteActionErrorSettledByUpstream } from './remote-refresh'

// The store's status slots are shared by same-id copies, so notices settle from the answer itself.

const historyReads = new WeakSet<SentCommit>()

/** Settle a failed commit, or one an earlier run sent, once this copy's status shows it was made. */
export function settleCommitNotice(
  context: RuntimeGitContext & { worktreeId: string },
  ownerHostId: ExecutionHostId | null,
  { branch, conflictOperation, didHitLimit, entries, head, readError }: GitStatusResult
): void {
  const store = findWorktreeOperationStore(context.worktreeId, ownerHostId)
  if (!store || readError !== undefined) {
    return
  }
  const { isCommitting, sentCommit } = store.getState()
  const observedStatus = { branch, head, entries }
  store.setState({ observedStatus })
  if (
    isCommitting ||
    !sentCommit ||
    // A capped list cannot show that a sent file or a conflict operation is gone.
    didHitLimit ||
    conflictOperation !== 'unknown' ||
    !sentCommitIsDone(sentCommit, observedStatus)
  ) {
    return
  }
  store.setState({ commitError: null })
  if (historyReads.has(sentCommit)) {
    return
  }
  historyReads.add(sentCommit)
  // The next commit must not reuse the message, but one that no commit holds is still unsent.
  getRuntimeGitHistory(context).then(
    ({ items }) => {
      // A commit sent during this read owns the draft now.
      if (store.getState().sentCommit !== sentCommit) {
        return
      }
      // Empty after a commit means Git could not read HEAD, so the next status reads again.
      if (items.length === 0) {
        historyReads.delete(sentCommit)
        return
      }
      writeSentCommit(store, null)
      if (historyHoldsSentCommit(items, sentCommit)) {
        writeWorktreeCommitDraft(store, (draft) =>
          draft.trim() === sentCommit.message ? '' : draft
        )
      }
    },
    // The next status reads again.
    () => historyReads.delete(sentCommit)
  )
}

/** The failed command may have moved the counts, so nothing read before now can be the baseline. */
export function recordFailedRemoteAction(
  store: WorktreeOperationStore,
  worktreeId: string,
  remoteActionError: SourceControlActionError
): void {
  beginRemoteMutationUpstreamRefresh(worktreeId)
  store.setState({ remoteActionError, observedUpstream: null })
}

/** Drop this copy's failed push or pull notice once its own counts show the work was done. */
export function settleRemoteActionNotice(
  worktreeId: string,
  ownerHostId: ExecutionHostId | null,
  { branch, conflictOperation }: GitStatusResult,
  upstreamStatus: GitUpstreamStatus
): void {
  const store = findWorktreeOperationStore(worktreeId, ownerHostId)
  // A paused rebase detaches HEAD, so its counts say nothing about the branch.
  if (!store || conflictOperation !== 'unknown') {
    return
  }
  const currentBranch = branch ? branchName(branch) : null
  const { observedUpstream, remoteActionError } = store.getState()
  // Another branch's counts must not replace those the failed branch is compared with.
  if (remoteActionError && remoteActionError.branchName !== currentBranch) {
    return
  }
  const settled =
    remoteActionError !== null &&
    observedUpstream?.branch === currentBranch &&
    remoteActionErrorSettledByUpstream(remoteActionError, observedUpstream.status, upstreamStatus)
  store.setState({
    observedUpstream: { branch: currentBranch, status: upstreamStatus },
    ...(settled ? { remoteActionError: null } : {})
  })
}
