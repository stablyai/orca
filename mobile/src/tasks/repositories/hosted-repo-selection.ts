import {
  getTaskProjectPickerGroups,
  type TaskRepo
} from '../../../../src/shared/work-items/task-repo-selection'
import { createRecordedHostedRepoClassifier } from './hosted-repo-classifier'

export {
  classifyRecordedHostedRepoChange,
  createRecordedHostedRepoClassifier,
  hasDroppedHostedRepo,
  isWideningFromRecordedSelection,
  isWideningFromRecordedSelectionWithIndex,
  type RecordedHostedRepoClassifier,
  type RecordedHostedSnapshotAction
} from './hosted-repo-classifier'

export function isHostedTaskRepo(repo: Pick<TaskRepo, 'kind'>): boolean {
  return repo.kind !== 'folder'
}

/** The hosted repos a list reads: one per project, as desktop reads them, so a twin on another host doesn't list every item twice. Empty selection means all. */
export function listTaskSourceRepos<T extends TaskRepo>(
  repos: readonly T[],
  selection: ReadonlySet<string>
): T[] {
  const selected = repos.filter(
    (repo) => isHostedTaskRepo(repo) && (selection.size === 0 || selection.has(repo.id))
  )
  return getTaskProjectPickerGroups(selected).map((group) => group.repo)
}

export function selectGitLabTodoSourceRepo<T extends TaskRepo>(
  repos: readonly T[],
  selectedId: string | null | undefined
): T | undefined {
  // Keep a missing explicit source from silently falling through to another account.
  if (selectedId) {
    return repos.find((repo) => isHostedTaskRepo(repo) && repo.id === selectedId)
  }
  return listTaskSourceRepos(repos, new Set())[0]
}

export function resolveTaskStreamRepos<T extends TaskRepo>(
  repos: readonly T[],
  selectedRepoIds: ReadonlySet<string>,
  selectedGitLabTodoRepoId: string | null | undefined,
  isGitLabTodos: boolean
): T[] {
  if (isGitLabTodos) {
    const inbox = selectGitLabTodoSourceRepo(repos, selectedGitLabTodoRepoId)
    return inbox ? [inbox] : []
  }
  return listTaskSourceRepos(repos, reconcileRepoSelection(repos, [...selectedRepoIds]))
}

// Empty selection means all repos; removing all stale selections must widen the filter rather than hide every row.
export function reconcileRepoSelection(
  repos: readonly TaskRepo[],
  persisted: readonly string[] | null | undefined
): Set<string> {
  if (!persisted || persisted.length === 0) {
    return new Set()
  }
  const availableIds = new Set(repos.filter(isHostedTaskRepo).map((repo) => repo.id))
  return new Set(persisted.filter((id) => availableIds.has(id)))
}

export function parseTaskRepoKey(repoKey: string): Set<string> {
  return new Set(repoKey ? repoKey.split('\n') : [])
}

export type HostedSourceRepoChange = {
  reposChanged: boolean
  droppedRepos: boolean
  /** True when an explicit selection currently matches no available repos and should not reset/reload (newly widened from a matched repo, or still widened with no shown repo dropped). */
  widenedFromSelection: boolean
  gitlabTodoSourceChanged: boolean
  droppedGitlabTodoSource: boolean
}

export type HostedRepoIndex<T extends TaskRepo = TaskRepo> = {
  byId: ReadonlyMap<string, readonly T[]>
  getAllSourceRepos: () => readonly T[]
  getAllSourceSignature: () => string
  getDefaultTodoRepo: () => T | undefined
}

function hostedRepoIdentity(repo: TaskRepo): string {
  return `${repo.executionHostId ?? ''}\0${repo.id}`
}

export function hostedReposSignature(repos: readonly TaskRepo[]): string {
  return repos.map(hostedRepoIdentity).sort().join('\n')
}

/** Pre-indexes hosted repos once so per-query cache checks scale linearly O(P + L) instead of O(P * L). */
export function createHostedRepoIndex<T extends TaskRepo>(repos: readonly T[]): HostedRepoIndex<T> {
  const byId = new Map<string, T[]>()
  const hostedRepos: T[] = []
  for (const repo of repos) {
    if (!isHostedTaskRepo(repo)) {
      continue
    }
    hostedRepos.push(repo)
    const id = repo.id
    const existing = byId.get(id)
    if (existing) {
      existing.push(repo)
    } else {
      byId.set(id, [repo])
    }
  }
  let allSourceRepos: T[] | undefined
  let allSourceSignature: string | undefined
  const getAllSourceRepos = (): readonly T[] => {
    allSourceRepos ??= getTaskProjectPickerGroups(hostedRepos).map((group) => group.repo)
    return allSourceRepos
  }
  return {
    byId,
    getAllSourceRepos,
    getAllSourceSignature: () => {
      allSourceSignature ??= hostedReposSignature(getAllSourceRepos())
      return allSourceSignature
    },
    getDefaultTodoRepo: () => getAllSourceRepos()[0]
  }
}

export function hasMatchingHostedRepo(
  index: HostedRepoIndex,
  selectedRepoIds: ReadonlySet<string>
): boolean {
  for (const id of selectedRepoIds) {
    if (index.byId.has(id)) {
      return true
    }
  }
  return false
}

export function resolveSourceSignatureWithIndex(
  index: HostedRepoIndex,
  selectedRepoIds: ReadonlySet<string>
): string {
  if (selectedRepoIds.size === 0) {
    return index.getAllSourceSignature()
  }
  const matched: TaskRepo[] = []
  for (const id of selectedRepoIds) {
    const repos = index.byId.get(id)
    if (repos) {
      matched.push(...repos)
    }
  }
  if (matched.length === 0) {
    return index.getAllSourceSignature()
  }
  return hostedReposSignature(getTaskProjectPickerGroups(matched).map((group) => group.repo))
}

export function resolveTodoSignatureWithIndex(
  index: HostedRepoIndex,
  selectedGitLabTodoRepoId: string | null | undefined
): string {
  const repo = selectedGitLabTodoRepoId
    ? index.byId.get(selectedGitLabTodoRepoId)?.[0]
    : index.getDefaultTodoRepo()
  return repo ? hostedRepoIdentity(repo) : ''
}

export function taskStreamSourceSignature(
  repos: readonly TaskRepo[],
  selectedRepoIds: ReadonlySet<string>,
  selectedGitLabTodoRepoId: string | null | undefined,
  isGitLabTodos: boolean
): string {
  return hostedReposSignature(
    resolveTaskStreamRepos(repos, selectedRepoIds, selectedGitLabTodoRepoId, isGitLabTodos)
  )
}

/** Pre-indexes previous and next repo lists once per server-list update so diffing many cached queries stays O(P + L). */
export function createServerRepoListDiffer(args: {
  repos: readonly TaskRepo[]
  previousServerRepos: readonly TaskRepo[]
  nextServerRepos: readonly TaskRepo[]
}) {
  const nextIndex = createHostedRepoIndex(args.repos)
  const classifier = createRecordedHostedRepoClassifier(() => nextIndex)
  let prevIndex: HostedRepoIndex | null = null
  const getPrevIndex = (): HostedRepoIndex => {
    if (!prevIndex) {
      const nextServerKeys = new Set(args.nextServerRepos.map(hostedRepoIdentity))
      const desktopRepos = args.repos.filter(
        (repo) => !nextServerKeys.has(hostedRepoIdentity(repo))
      )
      const previousRepos =
        args.previousServerRepos.length === 0
          ? desktopRepos
          : [...desktopRepos, ...args.previousServerRepos]
      prevIndex = createHostedRepoIndex(previousRepos)
    }
    return prevIndex
  }
  const diffSelection = (
    selectedRepoIds: ReadonlySet<string>,
    selectedGitLabTodoRepoId?: string | null
  ): HostedSourceRepoChange => {
    const previous = getPrevIndex()
    const prevMatched = hasMatchingHostedRepo(previous, selectedRepoIds)
    const nextMatched = hasMatchingHostedRepo(nextIndex, selectedRepoIds)
    const prevSig = resolveSourceSignatureWithIndex(previous, selectedRepoIds)
    const nextSig = resolveSourceSignatureWithIndex(nextIndex, selectedRepoIds)
    const droppedRepos = classifier.hasDropped(prevSig, nextSig)
    const addedRepos = classifier.hasDropped(nextSig, prevSig)
    const widenedFromSelection =
      selectedRepoIds.size > 0 && !nextMatched && (prevMatched || !droppedRepos)
    const prevTodoKey = resolveTodoSignatureWithIndex(previous, selectedGitLabTodoRepoId)
    const nextTodoKey = resolveTodoSignatureWithIndex(nextIndex, selectedGitLabTodoRepoId)
    const gitlabTodoSourceChanged = prevTodoKey !== nextTodoKey
    return {
      reposChanged: droppedRepos || addedRepos,
      droppedRepos,
      widenedFromSelection,
      gitlabTodoSourceChanged,
      droppedGitlabTodoSource: gitlabTodoSourceChanged && prevTodoKey !== ''
    }
  }
  return { nextIndex, diffSelection }
}

/** Compares resolved hosted source repos before and after a server repo list update. */
export function diffServerRepoListChange(args: {
  repos: readonly TaskRepo[]
  previousServerRepos: readonly TaskRepo[]
  nextServerRepos: readonly TaskRepo[]
  selectedRepoIds: ReadonlySet<string>
  selectedGitLabTodoRepoId?: string | null
}): HostedSourceRepoChange {
  return createServerRepoListDiffer(args).diffSelection(
    args.selectedRepoIds,
    args.selectedGitLabTodoRepoId
  )
}
