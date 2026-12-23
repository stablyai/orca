import { remoteKey } from '../../../../packages/quibo/src/workers/worker-org'
import type { Repo } from '../../../../shared/repository/repo-types'
import { resolveRepoSlug } from '../../lib/workspace/catalog/repo-slug-index'

/** `host/owner/name` of the checkout's `origin`; undefined when only its computer can tell. */
export function knownOriginRepository({ gitRemoteIdentity: id }: Repo): string | undefined {
  // Orca names a checkout by its `upstream` first, which for a fork is another repository.
  return id?.remoteName === 'origin' ? (remoteKey(id.remoteUrl) ?? undefined) : undefined
}

/** Asks the computer that has the checkout; null when it has no GitHub `origin`. */
export async function readOriginRepository(repo: Repo): Promise<string | null> {
  const known = knownOriginRepository(repo)
  if (known) {
    return known
  }
  const slug = await resolveRepoSlug(repo)
  // Only repositories outside github.com carry their host.
  return slug && slug.split('/').length === 2 ? `github.com/${slug}` : slug
}
