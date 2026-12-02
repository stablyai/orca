// Which of the team's Orca Cloud environments a delegation for a repository boots from.
import type { HostedEnvironmentListEntry } from '../../../shared/hosted-sandbox/hosted-environment-wire'

/** `owner/repo` of a GitHub URL (https or ssh), lowercased; null for any other host. */
export function githubSlugOfUrl(url: string): string | null {
  const match =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(
      url.trim()
    )
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null
}

/**
 * One that lists the repository: a built one first, then the one with the fewest other repos, then
 * the oldest, so the choice is stable between calls.
 */
export function pickDelegationEnvironment(
  environments: readonly HostedEnvironmentListEntry[],
  slug: string
): { environmentId: string; buildId?: string } | null {
  const wanted = slug.toLowerCase()
  const candidates = environments
    .filter((environment) => environment.repos.some((repo) => githubSlugOfUrl(repo.url) === wanted))
    .sort(
      (a, b) =>
        Number(b.activeBuildId !== null) - Number(a.activeBuildId !== null) ||
        a.repos.length - b.repos.length ||
        a.createdAt - b.createdAt
    )
  const chosen = candidates[0]
  if (!chosen) {
    return null
  }
  return chosen.activeBuildId
    ? { environmentId: chosen.id, buildId: chosen.activeBuildId }
    : { environmentId: chosen.id }
}
