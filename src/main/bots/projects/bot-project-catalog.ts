import type { BotLinkedProjectCatalog } from '#shared/bots/projects/bot-linked-projects'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'

type BotProjectCatalogStore = {
  getRepo?: (repoId: string) => Repo | undefined
  getRepos?: () => readonly Repo[]
  getProjects?: () => readonly Project[]
  getProjectHostSetups?: () => readonly ProjectHostSetup[]
}

/** The project catalog a bot context resolver reads, from whichever store methods it offers. */
export function botProjectCatalogFromStore(
  store: BotProjectCatalogStore | undefined
): BotLinkedProjectCatalog {
  if (!store) {
    return { projects: [], repos: [], projectHostSetups: [] }
  }
  const projects = store.getProjects?.() ?? []
  const projectHostSetups = store.getProjectHostSetups?.() ?? []
  const repos = store.getRepos?.()
  if (repos) {
    return { projects, repos, projectHostSetups }
  }
  if (!store.getRepo) {
    return { projects, repos: [], projectHostSetups }
  }
  const repoIds = new Set<string>()
  for (const project of projects) {
    for (const repoId of project.sourceRepoIds) {
      repoIds.add(repoId)
    }
    for (const member of project.members ?? []) {
      if (member.repoId) {
        repoIds.add(member.repoId)
      }
    }
  }
  for (const setup of projectHostSetups) {
    if (setup.repoId) {
      repoIds.add(setup.repoId)
    }
  }
  return {
    projects,
    repos: [...repoIds].flatMap((repoId) => {
      const repo = store.getRepo?.(repoId)
      return repo ? [repo] : []
    }),
    projectHostSetups
  }
}
