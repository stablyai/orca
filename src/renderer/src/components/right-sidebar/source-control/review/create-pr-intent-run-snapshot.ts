import {
  memberReviewChangedError,
  requireCompleteMemberIndex,
  unchangedIndex,
  unchangedReview,
  unchangedUpstream
} from '../panel/verify-member-proof'
import {
  bulkStageRuntimeGitPaths,
  stageRuntimeGitWorktreeScope
} from '@/runtime/source-control/git/runtime-git-working-tree-client'
import { readWorktreeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import { joinGitFilePath } from '@/lib/path'
import { operationGitContext } from '../listing/operation-target'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { isStageableStatusEntry } from '../../../../../../shared/source-control/listing/source-control-discard-all-sequence'
import type { MemberProof } from '../panel/task-folder-member-review'
import {
  createPrIntentGitStatusMatchesToken,
  getCreatePrIntentStagePaths,
  type CreatePrIntentRunToken
} from './create-pr-intent-flow'
import type { SourceControlOperationTarget } from '../listing/operation-target'
import type { SourceControlWorktreeContext } from '../listing/use-worktree-context'
import type { SourceControlCreatePrIntentProbes } from './use-create-pr-intent-probes'
import type { SourceControlBulkOperation } from '../commit/use-bulk-actions'

type SnapshotMutation = 'fast-forward' | 'save'

export type CreatePrIntentRunSnapshot = {
  abortIfStale: () => boolean
  readonly entries: GitStatusEntry[]
  memberProof?: MemberProof
  refreshIntentSnapshot: (mutation?: SnapshotMutation) => Promise<boolean>
  stageLatestIntentPaths: () => Promise<boolean>
  readonly upstreamStatus: SourceControlWorktreeContext['remoteStatus']
  wasAbortedByStaleTarget: () => boolean
}

/** The rules a save before staging can change: the text of every `.gitignore` with changes to stage. */
async function readListedIgnoreRules(
  target: SourceControlOperationTarget,
  entries: readonly GitStatusEntry[]
): Promise<string> {
  const rules: (string | null)[] = []
  for (const entry of entries) {
    if (/(^|\/)\.gitignore$/.test(entry.path) && isStageableStatusEntry(entry)) {
      const filePath = joinGitFilePath(target.worktreePath, entry.path)
      const text = await readWorktreeFileContent(operationGitContext(target), filePath).then(
        ({ content }) => content,
        // Deleted, or a link to nothing: a save would make it readable, so staying so is no change.
        () => null
      )
      rules.push(entry.path, text)
    }
  }
  return JSON.stringify(rules)
}

/** Use closure state so each async step reads the previous write without waiting for React. */
export function createCreatePrIntentRunSnapshot({
  initialEntries,
  initialHead,
  memberProof,
  initialUpstreamStatus,
  operationTarget,
  refreshGitStatusForCreatePrIntent,
  runIsCurrent,
  bulkOperation,
  token
}: {
  initialEntries: GitStatusEntry[]
  initialHead: string | null
  memberProof?: MemberProof
  initialUpstreamStatus: SourceControlWorktreeContext['remoteStatus']
  operationTarget: SourceControlOperationTarget
  refreshGitStatusForCreatePrIntent: SourceControlCreatePrIntentProbes['refreshGitStatusForCreatePrIntent']
  runIsCurrent: () => boolean
  bulkOperation: SourceControlBulkOperation
  token: CreatePrIntentRunToken
}): CreatePrIntentRunSnapshot {
  let latestStatusEntries = initialEntries
  let listingIsCapped = false
  let latestIgnoreRules: string | undefined
  let firstRead = true
  let latestUpstreamStatus = initialUpstreamStatus
  let abortedByStaleTarget = false

  const abortIfStale = (): boolean => {
    if (runIsCurrent()) {
      return false
    }
    abortedByStaleTarget = true
    return true
  }

  const refreshIntentSnapshot = async (mutation?: SnapshotMutation): Promise<boolean> => {
    const fastForward = mutation === 'fast-forward'
    const firstReview = firstRead ? memberProof : undefined
    const needsProofAfterUpdate =
      fastForward &&
      latestStatusEntries.some((entry) => entry.area === 'staged') &&
      !latestStatusEntries.some(isStageableStatusEntry)
    // Capture before the strict read so later edits cannot replace the run's proof.
    if (memberProof && (firstReview?.needsRefresh || needsProofAfterUpdate)) {
      memberProof.token = await memberProof.refresh()
      memberProof.refreshed = true
      memberProof.needsRefresh = false
    }
    const refreshed = await refreshGitStatusForCreatePrIntent(token)
    if (!refreshed) {
      return false
    }
    // Stop if a terminal checkout reaches this snapshot before React updates the target ref.
    if (!createPrIntentGitStatusMatchesToken(token, refreshed.status)) {
      abortedByStaleTarget = true
      return false
    }
    const ignoreRules =
      listingIsCapped || refreshed.status.didHitLimit
        ? await readListedIgnoreRules(operationTarget, refreshed.status.entries)
        : undefined
    if (abortIfStale()) {
      return false
    }
    if (memberProof) {
      requireCompleteMemberIndex(refreshed.status)
    }
    if (
      firstReview &&
      (!initialHead ||
        initialHead !== refreshed.status.head ||
        !unchangedUpstream(initialUpstreamStatus, refreshed.upstreamStatus) ||
        !unchangedReview(initialEntries, refreshed.status.entries))
    ) {
      throw memberReviewChangedError()
    }
    firstRead = false
    if (
      memberProof &&
      fastForward &&
      (!refreshed.upstreamStatus.hasUpstream ||
        refreshed.upstreamStatus.ahead !== 0 ||
        refreshed.upstreamStatus.behind !== 0 ||
        !unchangedIndex(latestStatusEntries, refreshed.status.entries))
    ) {
      throw memberReviewChangedError()
    }
    if (mutation === 'save') {
      const listed = new Set(latestStatusEntries.flatMap(({ path, oldPath }) => [path, oldPath]))
      // A saved `.gitignore` can expose files the user never saw in the list. A capped list may
      // not show them either, so there any changed rule stops the run.
      const exposesFiles = listingIsCapped
        ? ignoreRules !== latestIgnoreRules
        : refreshed.status.entries.some(({ path }) => !listed.has(path))
      if (exposesFiles) {
        throw memberReviewChangedError()
      }
    }
    latestIgnoreRules = ignoreRules
    latestStatusEntries = refreshed.status.entries
    listingIsCapped = refreshed.status.didHitLimit === true
    latestUpstreamStatus = refreshed.upstreamStatus
    return true
  }

  const stageLatestIntentPaths = async (): Promise<boolean> => {
    const stagePaths = getCreatePrIntentStagePaths({
      unstaged: latestStatusEntries.filter((entry) => entry.area === 'unstaged'),
      untracked: latestStatusEntries.filter((entry) => entry.area === 'untracked')
    })
    if (stagePaths.length === 0 && !listingIsCapped) {
      return true
    }
    const operation = bulkOperation.begin(operationTarget.worktreeId, 'stage')
    try {
      const context = operationGitContext(operationTarget)
      // A capped listing cannot name every change, so the host stages what it sees.
      await (listingIsCapped
        ? stageRuntimeGitWorktreeScope(context, 'all')
        : bulkStageRuntimeGitPaths(context, stagePaths))
    } finally {
      bulkOperation.finish(operation)
    }
    if (abortIfStale()) {
      return false
    }
    return refreshIntentSnapshot()
  }

  return {
    abortIfStale,
    memberProof,
    get entries() {
      return latestStatusEntries
    },
    refreshIntentSnapshot,
    stageLatestIntentPaths,
    get upstreamStatus() {
      return latestUpstreamStatus
    },
    wasAbortedByStaleTarget: () => abortedByStaleTarget
  }
}
