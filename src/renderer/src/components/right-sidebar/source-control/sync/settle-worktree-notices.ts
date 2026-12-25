import { getRuntimeGitHistory } from '@/runtime/source-control/git/runtime-git-status-client'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type {
  GitStatusResult,
  GitUpstreamStatus
} from '../../../../../../shared/git/status/git-status-types'
import { branchName } from '@/lib/source-control/branches/branch-name'
import { historyHoldsSentCommit, sentCommitIsDone } from '../commit/sent-commit'
import {
  findWorktreeOperationStore,
  writeWorktreeCommitDraft
} from '../panel/worktree-operation-store'
import { remoteActionErrorSettledByUpstream } from './remote-refresh'

// The store's status slots are shared by same-id copies, so notices settle from the answer itself.

/** Drop this copy's failed-commit notice once its own status shows the commit was made. */
export function settleCommitNotice(
  context: RuntimeGitContext & { worktreeId: string },
  ownerHostId: ExecutionHostId | null,
  { conflictOperation, didHitLimit, entries, head, readError }: GitStatusResult
): void {
  const store = findWorktreeOperationStore(context.worktreeId, ownerHostId)
  if (!store || readError !== undefined) {
    return
  }
  const { commitError, sentCommit } = store.getState()
  store.setState({ observedStatus: { head, entries } })
  if (
    !commitError ||
    !sentCommit ||
    // A capped list cannot show that a sent file or a conflict operation is gone.
    didHitLimit ||
    conflictOperation !== 'unknown' ||
    !sentCommitIsDone(sentCommit, head, entries)
  ) {
    return
  }
  store.setState({ commitError: null })
  // The next commit must not reuse the message, but one that no commit holds is still unsent.
  getRuntimeGitHistory(context).then(
    ({ items }) => {
      if (historyHoldsSentCommit(items, sentCommit)) {
        writeWorktreeCommitDraft(store, (draft) =>
          draft.trim() === sentCommit.message ? '' : draft
        )
      }
    },
    () => {}
  )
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
  const { observedUpstreamStatus, remoteActionError } = store.getState()
  const settled =
    remoteActionError !== null &&
    remoteActionErrorSettledByUpstream(
      remoteActionError,
      observedUpstreamStatus,
      upstreamStatus,
      branch ? branchName(branch) : null
    )
  store.setState({
    observedUpstreamStatus: upstreamStatus,
    ...(settled ? { remoteActionError: null } : {})
  })
}
