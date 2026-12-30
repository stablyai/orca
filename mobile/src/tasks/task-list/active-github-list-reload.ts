import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import {
  classifyRecordedHostedRepoChange,
  createHostedRepoIndex,
  diffServerRepoListChange,
  resolveSourceSignatureWithIndex,
  type HostedRepoIndex,
  type HostedSourceRepoChange
} from '../repositories/hosted-repo-selection'

export type ActiveGitHubListReloadPlan =
  | { kind: 'keep' }
  | { kind: 'reload'; droppedRepos: boolean }

export function resolveActiveGitHubListReload(args: {
  activeListHash: string
  recorded: string | undefined
  inFlight?: string | undefined
  repos: readonly RepoSummary[]
  previousServerRepos: readonly RepoSummary[]
  nextServerRepos: readonly RepoSummary[]
  selectedRepoIds: ReadonlySet<string>
  lastSync: {
    resetListHashes: ReadonlySet<string>
    nextIndex: HostedRepoIndex
    diffSelection: (selectedRepoIds: ReadonlySet<string>) => HostedSourceRepoChange
  } | null
}): ActiveGitHubListReloadPlan {
  const { activeListHash, inFlight, lastSync, recorded, repos, selectedRepoIds } = args
  if (lastSync?.resetListHashes.has(activeListHash)) {
    return { kind: 'reload', droppedRepos: true }
  }
  let nextIndex: HostedRepoIndex | undefined
  let nextSignature: string | undefined
  const classify = (source: string) => {
    const resolvedIndex = (nextIndex ??= lastSync?.nextIndex ?? createHostedRepoIndex(repos))
    const resolvedSignature = (nextSignature ??= resolveSourceSignatureWithIndex(
      resolvedIndex,
      selectedRepoIds
    ))
    return classifyRecordedHostedRepoChange({
      recorded: source,
      nextIndex: resolvedIndex,
      selectedRepoIds,
      nextSignature: resolvedSignature
    })
  }
  if (recorded !== undefined) {
    const recordedAction = classify(recorded)
    if (recordedAction === 'reset') {
      return { kind: 'reload', droppedRepos: true }
    }
    if (
      recordedAction === 'invalidate' ||
      (inFlight !== undefined && classify(inFlight) !== 'keep')
    ) {
      return { kind: 'reload', droppedRepos: false }
    }
    return { kind: 'keep' }
  }
  const diff = lastSync
    ? lastSync.diffSelection(selectedRepoIds)
    : diffServerRepoListChange({
        repos,
        previousServerRepos: args.previousServerRepos,
        nextServerRepos: args.nextServerRepos,
        selectedRepoIds
      })
  if (diff.reposChanged && !diff.widenedFromSelection) {
    return { kind: 'reload', droppedRepos: diff.droppedRepos }
  }
  if (inFlight !== undefined && classify(inFlight) !== 'keep') {
    return { kind: 'reload', droppedRepos: false }
  }
  return { kind: 'keep' }
}
