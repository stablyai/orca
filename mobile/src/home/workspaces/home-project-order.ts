import { homeRepoKey } from './use-home-repo-catalogs'

/** Each computer's served sidebar order, rescored to this list's scoped repo keys; undefined when no desktop answers. */
export function homeManualRepoOrderRankById(
  hosts: readonly { id: string }[],
  sectionsById: Readonly<Record<string, { repos: readonly { id: string }[] } | null | undefined>>
): ReadonlyMap<string, number> | undefined {
  const ranks = new Map<string, number>()
  for (const host of hosts) {
    const repos = sectionsById[host.id]?.repos ?? []
    for (const [index, repo] of repos.entries()) {
      const key = homeRepoKey(host.id, repo.id)
      if (!ranks.has(key)) {
        ranks.set(key, index)
      }
    }
  }
  return ranks.size > 0 ? ranks : undefined
}
