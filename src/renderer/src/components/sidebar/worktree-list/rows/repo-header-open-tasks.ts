import { useAppStore } from '@/store'
import { isGitHubBackedRepo } from '../../../../../../shared/project/host-setup/project-host-setup-projection'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { TaskProvider } from '../../../../../../shared/work-items/task-providers'
import {
  getTaskEligibleRepos,
  getTaskProjectPickerGroups
} from '../../../../../../shared/work-items/task-repo-selection'

function collectUniqueRepos(repo: Repo, hostRepos?: ReadonlyMap<string, Repo>): Repo[] {
  if (!hostRepos || hostRepos.size === 0) {
    return [repo]
  }
  const seen = new Set<string>([repo.id])
  const candidates: Repo[] = [repo]
  for (const hostRepo of hostRepos.values()) {
    if (!seen.has(hostRepo.id)) {
      seen.add(hostRepo.id)
      candidates.push(hostRepo)
    }
  }
  return candidates
}

export function resolveRepoTasksTarget(
  repo: Repo,
  hostRepos?: ReadonlyMap<string, Repo>
): Repo | null {
  const eligible = getTaskEligibleRepos(collectUniqueRepos(repo, hostRepos))
  if (eligible.length === 0) {
    return null
  }
  if (eligible.some((candidate) => candidate.id === repo.id)) {
    return repo
  }
  return getTaskProjectPickerGroups(eligible)[0]?.repo ?? eligible[0] ?? null
}

export function resolveRepoTasksSource(
  repo: Repo,
  args: { defaultTaskSource?: TaskProvider | null; gitlabInstalled: boolean }
): TaskProvider | undefined {
  const rawHost = repo.gitRemoteIdentity?.canonicalKey.split('/')[0]?.toLowerCase()
  const host = rawHost && rawHost.length > 0 ? rawHost : undefined

  if (
    isGitHubBackedRepo(repo) ||
    host === 'github.com' ||
    host?.endsWith('.github.com') ||
    repo.upstream != null
  ) {
    return 'github'
  }
  if (
    (host === 'gitlab.com' || (host !== undefined && host.includes('gitlab'))) &&
    args.gitlabInstalled
  ) {
    return 'gitlab'
  }
  if (repo.defaultJiraProject != null) {
    return 'jira'
  }
  if (args.defaultTaskSource === 'linear') {
    return 'github'
  }
  return undefined
}

export function openRepoTasks(repo: Repo, hostRepos?: ReadonlyMap<string, Repo>): void {
  const targetRepo = resolveRepoTasksTarget(repo, hostRepos)
  if (!targetRepo) {
    return
  }
  const state = useAppStore.getState()
  const taskSource = resolveRepoTasksSource(targetRepo, {
    defaultTaskSource: state.settings?.defaultTaskSource,
    gitlabInstalled: state.preflightStatus?.glab?.installed === true
  })
  state.openTaskPage({
    preselectedRepoId: targetRepo.id,
    replaceRepoSelection: true,
    ...(taskSource ? { taskSource } : {})
  })
}
