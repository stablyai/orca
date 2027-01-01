import type { Repo } from '#shared/repository/repo-types'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { AppState } from '@/store/types'
import { DEFAULT_SPACE_ID, moveProjects, spaceIdOfProject } from './space-layout'
import { isScoped } from './space-scope'
import { readSpaces, saveSpaces } from './space-storage'

type Catalog = Pick<AppState, 'projects' | 'repos'>

/** A second clone on one computer is listed as its own project, so then none count as copies. */
export function copiesOnOtherHosts({ projects, repos }: Catalog, repo: Repo): Repo[] {
  const project = projects.find(({ sourceRepoIds }) => sourceRepoIds.includes(repo.id))
  const copies = repos.filter(({ id }) => id !== repo.id && project?.sourceRepoIds.includes(id))
  const hostIds = new Set([repo, ...copies].map(getRepoExecutionHostId))
  return hostIds.size > copies.length ? copies : []
}

/** What the user just added joins its copies, or the Space on screen: elsewhere it would vanish. */
export function claimAddedProjects(catalog: Catalog, projectIds: readonly string[]): void {
  const spaces = readSpaces()
  if (!isScoped(spaces)) {
    return
  }
  const { layout, active } = spaces
  for (const id of projectIds) {
    if (spaceIdOfProject(layout, id) === DEFAULT_SPACE_ID) {
      // The refresh can fail or miss the project, and then its copies are unknown.
      const repo = catalog.repos.find((entry) => entry.id === id)
      const [copy] = repo ? copiesOnOtherHosts(catalog, repo) : []
      const spaceId = copy ? spaceIdOfProject(layout, copy.id) : active.id
      if (spaceId !== DEFAULT_SPACE_ID) {
        saveSpaces((current) => moveProjects(current, [id], spaceId))
      }
    }
  }
}

/** Call before the request: a list refresh can show the new project before the answer comes. */
export function claimIfAdded(getCatalog: () => Catalog): (projectId: string) => void {
  const known = new Set(getCatalog().repos.map(({ id }) => id))
  return (id) => {
    if (!known.has(id)) {
      claimAddedProjects(getCatalog(), [id])
    }
  }
}
