import { registrableDomainOf } from './browser-password-origin'

export type UsernameCandidate = { username: string; at: number }

// Chrome keeps a username typed on step one of a sign-in for five minutes.
export const USERNAME_CANDIDATE_TTL_MS = 5 * 60 * 1000
const MAX_USERNAME_CANDIDATES = 10

export class BrowserPasswordUsernames {
  private readonly usernameCandidates = new Map<string, UsernameCandidate>()
  private readonly unresolvedPicks = new Map<string, { at: number; matchesRetry: boolean }>()

  constructor(private readonly now: () => number) {}

  canPick(origin: string): boolean {
    const site = registrableDomainOf(origin)
    const cutoff = this.now() - USERNAME_CANDIDATE_TTL_MS
    for (const [key, { at: pickedAt }] of this.unresolvedPicks) {
      if (pickedAt < cutoff) {
        this.unresolvedPicks.delete(key)
      }
    }
    return (
      !!site &&
      (this.unresolvedPicks.has(site) || this.unresolvedPicks.size < MAX_USERNAME_CANDIDATES)
    )
  }

  dispose(): void {
    this.usernameCandidates.clear()
    this.unresolvedPicks.clear()
  }

  picked(origin: string, matchesRetry = false): void {
    const site = registrableDomainOf(origin)
    if (!site || !this.canPick(origin)) {
      return
    }
    // A conflicting pick or edit stays unresolved until an explicit username is submitted.
    const prior = this.unresolvedPicks.get(site)
    this.usernameCandidates.delete(site)
    this.unresolvedPicks.set(site, {
      at: matchesRetry && prior ? prior.at : this.now(),
      matchesRetry: matchesRetry && prior?.matchesRetry !== false
    })
  }

  remember(origin: string, candidate: UsernameCandidate): void {
    const site = registrableDomainOf(origin)
    if (!site) {
      return
    }
    this.unresolvedPicks.delete(site)
    this.usernameCandidates.delete(site)
    this.usernameCandidates.set(site, candidate)
    const oldest = this.usernameCandidates.keys().next().value
    if (this.usernameCandidates.size > MAX_USERNAME_CANDIDATES && oldest) {
      this.usernameCandidates.delete(oldest)
    }
  }

  restore(origin: string, username: string): void {
    const current = this.peek(origin)
    // A form return can restore a known username, but cannot renew an intervening pick.
    if (
      current === null &&
      !this.unresolvedPicks.get(registrableDomainOf(origin) ?? '')?.matchesRetry
    ) {
      return
    }
    if (!current) {
      this.remember(origin, { username, at: this.now() })
    }
  }

  peek(origin: string): UsernameCandidate | null | undefined {
    const site = registrableDomainOf(origin)
    if (!site) {
      return undefined
    }
    const cutoff = this.now() - USERNAME_CANDIDATE_TTL_MS
    const pickedAt = this.unresolvedPicks.get(site)?.at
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
