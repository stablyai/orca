import { isStageableStatusEntry } from '../../../../../../shared/source-control/listing/source-control-discard-all-sequence'
import type {
  GitStatusEntry,
  GitStatusResult,
  GitUpstreamStatus
} from '../../../../../../shared/git/status/git-status-types'
import { translate } from '@/i18n/i18n'
import { getRuntimeGitUpstreamStatus } from '@/runtime/source-control/git/runtime-git-sync-client'
import { SyncRequiresReviewError } from '@/lib/source-control/remote/source-control-remote-error'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { operationGitContext, type SourceControlOperationTarget } from '../listing/operation-target'
import type { MemberProof } from './task-folder-member-review'

export function unchangedIndex(before: GitStatusEntry[], after: GitStatusEntry[]): boolean {
  const previous = new Map<string, GitStatusEntry>()
  for (const entry of before) {
    if (entry.area === 'staged') {
      previous.set(entry.path, entry)
    }
  }
  for (const entry of after) {
    if (entry.area !== 'staged') {
      continue
    }
    if (!entry.indexOid) {
      throw new SyncRequiresReviewError('Update the workspace host to verify the staged files.')
    }
    const old = previous.get(entry.path)
    if (
      !old ||
      old.indexOid !== entry.indexOid ||
      old.indexMode !== entry.indexMode ||
      old.status !== entry.status ||
      old.oldPath !== entry.oldPath
    ) {
      return false
    }
    previous.delete(entry.path)
  }
  return previous.size === 0
}

export function unchangedReview(before: GitStatusEntry[], after: GitStatusEntry[]): boolean {
  const intended = new Map(
    before.filter(isStageableStatusEntry).map((entry) => [entry.path, entry])
  )
  const pending = after.filter(isStageableStatusEntry)
  return (
    unchangedIndex(before, after) &&
    intended.size === pending.length &&
    pending.every((entry) => {
      const old = intended.get(entry.path)
      return old?.area === entry.area && old.status === entry.status
    })
  )
}

export function unchangedUpstream(
  displayed: GitUpstreamStatus | undefined,
  current: GitUpstreamStatus
): boolean {
  return (
    !!displayed &&
    displayed.hasUpstream === current.hasUpstream &&
    displayed.upstreamName === current.upstreamName &&
    displayed.ahead === current.ahead &&
    displayed.behind === current.behind &&
    (!displayed.upstreamOid || displayed.upstreamOid === current.upstreamOid)
  )
}

export function reviewedPushLease(upstream: GitUpstreamStatus | undefined) {
  if (!upstream?.hasUpstream || !upstream.upstreamName || !upstream.upstreamOid) {
    throw new SyncRequiresReviewError('Refresh and review the remote branch before force pushing.')
  }
  return { upstreamName: upstream.upstreamName, upstreamOid: upstream.upstreamOid }
}

export function memberReviewChangedError(): SyncRequiresReviewError {
  return new SyncRequiresReviewError(
    translate(
      'auto.components.right.sidebar.SourceControl.memberReviewChanged',
      'Repository changed. Refresh and review the changes before retrying.'
    )
  )
}

export function requireCompleteMemberIndex(status: GitStatusResult): void {
  // The staged supplement has its own cap. The host token can cover more files than the panel shows.
  if (status.didHitLimit) {
    throw new SyncRequiresReviewError(
      translate(
        'auto.components.right.sidebar.SourceControl.incompleteTaskIndex',
        'Source Control can’t show all changes. Reduce the change set and refresh before committing.'
      )
    )
  }
}

// Pin the proof before reading the index. A later edit must fail the host's token check.
export async function verifyMemberProof(
  proof: MemberProof,
  target: SourceControlOperationTarget,
  head: string | null,
  branchName: string,
  entries: GitStatusEntry[],
  action:
    | { kind: 'commit' }
    | { kind: 'commit_push' | 'push'; upstream: GitUpstreamStatus | undefined }
): Promise<void> {
  if (proof.needsRefresh) {
    proof.token = await proof.refresh()
    proof.needsRefresh = false
  }
  const context = operationGitContext(target)
  const status = await getRuntimeGitStatus(context, {
    admissionTier: 'interactive',
    wakeWslDistro: true,
    includeLineStats: false,
    includeUpstreamStatus: false
  })
  if (action.kind !== 'push') {
    requireCompleteMemberIndex(status)
  }
  if (
    status.readError ||
    (status.head ?? null) !== head ||
    status.branch !== (branchName ? `refs/heads/${branchName}` : undefined) ||
    !unchangedReview(entries, status.entries) ||
    (action.kind !== 'commit' &&
      (!branchName ||
        !unchangedUpstream(
          action.upstream,
          await getRuntimeGitUpstreamStatus(context, target.pushTarget)
        )))
  ) {
    throw memberReviewChangedError()
  }
}
