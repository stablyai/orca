import { UNSIGNED_REMOTE_NAME_LISTING_TTL_MS } from '../../git/remotes/remote-name-listing'
import { NEGATIVE_ENTRY_TTL_MS } from '../../git/remotes/remote-ref-probe-cache'
import type { ProjectRef } from './project-ref-parser'

const PROJECT_REF_CACHE_MAX_ENTRIES = 512

type CachedProjectRef = { value: ProjectRef | null; expiresAt: number; configSignature?: string }

export const projectRefCache = new Map<string, CachedProjectRef>()

export function rememberProjectRefCacheEntry(
  cacheKey: string,
  value: ProjectRef | null,
  configSignature?: string
): void {
  // Git config signatures omit global Git, SSH and auth configuration, so signed hits also expire.
  projectRefCache.set(cacheKey, {
    value,
    expiresAt:
      Date.now() +
      (configSignature === undefined ? UNSIGNED_REMOTE_NAME_LISTING_TTL_MS : NEGATIVE_ENTRY_TTL_MS),
    ...(configSignature !== undefined ? { configSignature } : {})
  })
  while (projectRefCache.size > PROJECT_REF_CACHE_MAX_ENTRIES) {
    const oldestKey = projectRefCache.keys().next().value
    if (oldestKey === undefined) {
      return
    }
    projectRefCache.delete(oldestKey)
  }
}
