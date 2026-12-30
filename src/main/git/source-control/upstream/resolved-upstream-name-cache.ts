import type { EffectiveGitUpstream } from '#shared/git/remotes/git-effective-upstream'

// Keep the resolved upstream so each poll needs just one rev-list, even for ambiguous names.
export const RESOLVED_UPSTREAM_NAME_CACHE_TTL_MS = 60_000

type ResolvedUpstreamNameCacheEntry = {
  upstream: EffectiveGitUpstream
  upstreamIsFormerBranchName?: boolean
  expiresAt: number
}

export const resolvedUpstreamNameCache = new Map<string, ResolvedUpstreamNameCacheEntry>()
