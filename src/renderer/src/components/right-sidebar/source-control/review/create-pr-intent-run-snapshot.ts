import { bulkStageRuntimeGitPaths } from '@/runtime/source-control/git/runtime-git-working-tree-client'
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

type MemberMutation = 'fast-forward' | string[]

function unchangedIndexOutside(
  before: GitStatusEntry[],
  after: GitStatusEntry[],
  paths: string[]
): boolean {
  const intended = new Set(paths)
  const previous = new Map<string, GitStatusEntry>()
  for (const entry of before) {
    if (entry.area === 'staged' && !intended.has(entry.path)) {
      previous.set(entry.path, entry)
    }
  }
  for (const entry of after) {
    if (entry.area !== 'staged' || intended.has(entry.path)) {
      continue
    }
    const old = previous.get(entry.path)
    if (
      !old ||
      !entry.indexOid ||
      old.indexOid !== entry.indexOid ||
      old.status !== entry.status ||
      old.oldPath !== entry.oldPath
    ) {
      return false
    }
    previous.delete(entry.path)
  }
  return previous.size === 0
}

export type CreatePrIntentRunSnapshot = {
  abortIfStale: () => boolean
  readonly entries: GitStatusEntry[]
  memberProof?: MemberProof
  refreshIntentSnapshot: (mutation?: MemberMutation) => Promise<boolean>
  stageLatestIntentPaths: (reason?: 'recovery') => Promise<boolean>
  readonly upstreamStatus: SourceControlWorktreeContext['remoteStatus']
  wasAbortedByStaleTarget: () => boolean
}

/** Use closure state so each async step reads the previous write without waiting for React. */
export function createCreatePrIntentRunSnapshot({
  initialEntries,
  memberProof,
  initialUpstreamStatus,
  operationTarget,
  refreshGitStatusForCreatePrIntent,
  runIsCurrent,
  setIsExecutingBulk,
  token
}: {
  initialEntries: GitStatusEntry[]
  memberProof?: MemberProof
  initialUpstreamStatus: SourceControlWorktreeContext['remoteStatus']
  operationTarget: SourceControlOperationTarget
  refreshGitStatusForCreatePrIntent: SourceControlCreatePrIntentProbes['refreshGitStatusForCreatePrIntent']
  runIsCurrent: () => boolean
  setIsExecutingBulk: (value: boolean) => void
  token: CreatePrIntentRunToken
}): CreatePrIntentRunSnapshot {
  let latestStatusEntries = initialEntries
  let latestHead: string | undefined
  let latestUpstreamStatus = initialUpstreamStatus
  let abortedByStaleTarget = false

  const abortIfStale = (): boolean => {
    if (runIsCurrent()) {
      return false
    }
    abortedByStaleTarget = true
    return true
  }

  const refreshIntentSnapshot = async (mutation?: MemberMutation): Promise<boolean> => {
    const fastForward = mutation === 'fast-forward'
    // Capture before the strict read so later edits cannot replace the run's proof.
    if (
      memberProof &&
      mutation &&
      (!fastForward ||
        (latestStatusEntries.some((entry) => entry.area === 'staged') &&
          !latestStatusEntries.some(isStageableStatusEntry)))
    ) {
      memberProof.token = await memberProof.refresh()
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
    if (abortIfStale()) {
      return false
    }
    if (memberProof && mutation) {
      const headMatches = fastForward
        ? refreshed.upstreamStatus.hasUpstream && refreshed.upstreamStatus.ahead === 0
        : latestHead && latestHead === refreshed.status.head
      if (
        !headMatches ||
        !unchangedIndexOutside(
          latestStatusEntries,
          refreshed.status.entries,
          fastForward ? [] : mutation
        )
      ) {
        throw new Error('Repository changed during review preparation')
      }
    }
    latestHead = refreshed.status.head
    latestStatusEntries = refreshed.status.entries
    latestUpstreamStatus = refreshed.upstreamStatus
    return true
  }

  const stageLatestIntentPaths = async (reason?: 'recovery'): Promise<boolean> => {
    const stagePaths = getCreatePrIntentStagePaths({
      unstaged: latestStatusEntries.filter((entry) => entry.area === 'unstaged'),
      untracked: latestStatusEntries.filter((entry) => entry.area === 'untracked')
    })
    if (stagePaths.length === 0) {
      return true
    }
    setIsExecutingBulk(true)
    try {
      await bulkStageRuntimeGitPaths(operationGitContext(operationTarget), stagePaths)
    } finally {
      setIsExecutingBulk(false)
    }
    if (abortIfStale()) {
      return false
    }
    return refreshIntentSnapshot(reason === 'recovery' ? undefined : stagePaths)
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
