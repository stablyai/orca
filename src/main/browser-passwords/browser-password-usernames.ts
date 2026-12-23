import { registrableDomainOf } from './browser-password-origin'

export type UsernameCandidate = { username: string; at: number }

// Chrome keeps a username typed on step one of a sign-in for five minutes.
export const USERNAME_CANDIDATE_TTL_MS = 5 * 60 * 1000
const MAX_USERNAME_CANDIDATES = 10

export class BrowserPasswordUsernames {
  private readonly usernameCandidates = new Map<string, UsernameCandidate>()
  private lastEvictedPick = -Infinity
  private readonly unresolvedPicks = new Map<string, number>()

  constructor(private readonly now: () => number) {}

  hasEvictedPick(at: number): boolean {
    return at - this.lastEvictedPick <= USERNAME_CANDIDATE_TTL_MS
  }

  dispose(): void {
    this.usernameCandidates.clear()
    this.unresolvedPicks.clear()
    this.lastEvictedPick = -Infinity
  }

  remember(origin: string, candidate: UsernameCandidate | null): void {
    const site = registrableDomainOf(origin)
    if (!site) {
      return
    }
    this.clear(origin)
    if (candidate) {
      this.usernameCandidates.set(site, candidate)
    } else {
      // An unrelated sign-in cannot evict an unresolved pick from the candidate list.
      this.unresolvedPicks.set(site, this.now())
    }
    const entries = candidate ? this.usernameCandidates : this.unresolvedPicks
    const oldest = entries.keys().next().value
    if (entries.size > MAX_USERNAME_CANDIDATES && oldest) {
      // Excess picks can still invalidate unnamed attempts until their original deadline.
      this.lastEvictedPick = this.unresolvedPicks.get(oldest) ?? this.lastEvictedPick
      entries.delete(oldest)
    }
  }

  peek(origin: string): UsernameCandidate | null | undefined {
    const site = registrableDomainOf(origin)
    if (!site) {
      return undefined
    }
    const cutoff = this.now() - USERNAME_CANDIDATE_TTL_MS
    const pickedAt = this.unresolvedPicks.get(site)
    if (pickedAt !== undefined && pickedAt >= cutoff) {
      return null
    }
    const candidate = this.usernameCandidates.get(site)
    return candidate && candidate.at >= cutoff ? candidate : undefined
  }

  clear(origin: string): void {
    const site = registrableDomainOf(origin)
    if (site) {
      this.usernameCandidates.delete(site)
      this.unresolvedPicks.delete(site)
    }
  }
}
