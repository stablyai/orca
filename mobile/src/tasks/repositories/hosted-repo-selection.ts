import {
  getTaskProjectPickerGroups,
  type TaskRepo
} from '../../../../src/shared/work-items/task-repo-selection'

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
  /** True when an explicit selection currently matches no available repos (e.g. selected server offline or disconnected) and would widen to unrelated repos. */
  widenedFromSelection: boolean
  gitlabTodoSourceChanged: boolean
  droppedGitlabTodoSource: boolean
}

function hostedRepoIdentity(repo: TaskRepo): string {
  return `${repo.executionHostId ?? ''}\0${repo.id}`
}

export function hostedReposSignature(repos: readonly TaskRepo[]): string {
  return repos.map(hostedRepoIdentity).sort().join('\n')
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

/** True when a previously cached signature included at least one repo no longer in the next signature. */
export function hasDroppedHostedRepo(previousSignature: string, nextSignature: string): boolean {
  if (!previousSignature) {
    return false
  }
  const nextSet = new Set(nextSignature ? nextSignature.split('\n') : [])
  return previousSignature.split('\n').some((key) => !nextSet.has(key))
}

/** True when `recordedSignature` holds an explicitly selected repo that is currently absent from `repos`. */
export function isWideningFromRecordedSelection(
  recordedSignature: string,
  repos: readonly TaskRepo[],
  selectedRepoIds: ReadonlySet<string>
): boolean {
  if (
    selectedRepoIds.size === 0 ||
    !recordedSignature ||
    reconcileRepoSelection(repos, [...selectedRepoIds]).size > 0
  ) {
    return false
  }
  return recordedSignature.split('\n').some((entry) => {
    const sep = entry.indexOf('\0')
    return selectedRepoIds.has(sep === -1 ? entry : entry.slice(sep + 1))
  })
}

/** Compares resolved hosted source repos before and after a server repo list update. */
export function diffServerRepoListChange(args: {
  repos: readonly TaskRepo[]
  previousServerRepos: readonly TaskRepo[]
  nextServerRepos: readonly TaskRepo[]
  selectedRepoIds: ReadonlySet<string>
  selectedGitLabTodoRepoId?: string | null
}): HostedSourceRepoChange {
  const nextServerKeys = new Set(args.nextServerRepos.map(hostedRepoIdentity))
  const desktopRepos = args.repos.filter((repo) => !nextServerKeys.has(hostedRepoIdentity(repo)))
  const previousRepos =
    args.previousServerRepos.length === 0
      ? desktopRepos
      : [...desktopRepos, ...args.previousServerRepos]
  const persisted = [...args.selectedRepoIds]
  const prevMatched = reconcileRepoSelection(previousRepos, persisted)
  const nextMatched = reconcileRepoSelection(args.repos, persisted)
  const widenedFromSelection = persisted.length > 0 && nextMatched.size === 0
  const prevSources = listTaskSourceRepos(previousRepos, prevMatched).map(hostedRepoIdentity)
  const nextSources = listTaskSourceRepos(args.repos, nextMatched).map(hostedRepoIdentity)
  const prevSourceSet = new Set(prevSources)
  const nextSourceSet = new Set(nextSources)
  const droppedRepos = prevSources.some((key) => !nextSourceSet.has(key))
  const addedRepos = nextSources.some((key) => !prevSourceSet.has(key))
  const prevTodo = selectGitLabTodoSourceRepo(previousRepos, args.selectedGitLabTodoRepoId)
  const nextTodo = selectGitLabTodoSourceRepo(args.repos, args.selectedGitLabTodoRepoId)
  const prevTodoKey = prevTodo ? hostedRepoIdentity(prevTodo) : null
  const nextTodoKey = nextTodo ? hostedRepoIdentity(nextTodo) : null
  const gitlabTodoSourceChanged = prevTodoKey !== nextTodoKey
  return {
    reposChanged: droppedRepos || addedRepos,
    droppedRepos,
    widenedFromSelection,
    gitlabTodoSourceChanged,
    droppedGitlabTodoSource: gitlabTodoSourceChanged && prevTodoKey !== null
  }
}
