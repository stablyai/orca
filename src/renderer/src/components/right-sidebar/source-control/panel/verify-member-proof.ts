import { isStageableStatusEntry } from '../../../../../../shared/source-control/listing/source-control-discard-all-sequence'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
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
    const old = previous.get(entry.path)
    if (
      !old ||
      !entry.indexOid ||
      old.indexOid !== entry.indexOid ||
      old.indexExecutable !== entry.indexExecutable ||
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

// Pin the proof before reading the index. A later edit must fail the host's token check.
export async function verifyMemberProof(
  proof: MemberProof,
  target: SourceControlOperationTarget,
  head: string | null,
  branchName: string,
  entries: GitStatusEntry[]
): Promise<void> {
  if (proof.needsRefresh) {
    proof.token = await proof.refresh()
    proof.needsRefresh = false
  }
  const status = await getRuntimeGitStatus(operationGitContext(target), {
    admissionTier: 'interactive',
    wakeWslDistro: true,
    includeLineStats: false,
    includeUpstreamStatus: false
  })
  if (
    status.readError ||
    !head ||
    status.head !== head ||
    status.branch !== `refs/heads/${branchName}` ||
    !unchangedReview(entries, status.entries)
  ) {
    throw new Error('Repository changed. Refresh and review the changes before retrying.')
  }
}
