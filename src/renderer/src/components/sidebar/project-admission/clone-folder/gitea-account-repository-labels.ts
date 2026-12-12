import type { GiteaAccountRepository } from '../../../../../../shared/gitea/gitea-types'

/** The installation a clone URL belongs to, e.g. `git.example.com/forge` for `.../forge/team/app.git`. */
export function giteaRepositoryServerLabel(repository: GiteaAccountRepository): string {
  try {
    const url = new URL(repository.cloneUrl)
    const suffix = `/${repository.fullName}`.toLowerCase()
    const path = url.pathname.replace(/\.git$/i, '').replace(/\/+$/, '')
    const basePath = path.toLowerCase().endsWith(suffix) ? path.slice(0, -suffix.length) : ''
    return `${url.host}${basePath}`
  } catch {
    return repository.cloneUrl
  }
}

/** Full names that more than one connected server lists, so their rows need the server beside them. */
export function ambiguousGiteaRepositoryNames(
  repositories: readonly GiteaAccountRepository[]
): Set<string> {
  const counts = new Map<string, number>()
  for (const repository of repositories) {
    const key = repository.fullName.toLowerCase()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return new Set([...counts].filter(([, count]) => count > 1).map(([name]) => name))
}
