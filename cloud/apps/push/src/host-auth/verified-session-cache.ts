export type VerifiedSession = { ok: true; hostFingerprint: string; expiresAt: number }

// Upper bound on how long another gateway instance can accept a replaced session.
export const SESSION_CACHE_TTL_MS = 5 * 60_000
export const SESSION_CACHE_MAX_ENTRIES = 10_000

type Entry = { session: VerifiedSession; cachedUntil: number }

export class VerifiedSessionCache {
  private readonly entries = new Map<string, Entry>()
  // Hosts invalidated while each pending lookup runs; such a lookup may have read the deleted row.
  private readonly pendingLookups = new Set<Set<string>>()

  constructor(
    private readonly now: () => number,
    private readonly maxEntries = SESSION_CACHE_MAX_ENTRIES
  ) {}

  get(tokenHash: string): VerifiedSession | null {
    const entry = this.entries.get(tokenHash)
    if (!entry) {
      return null
    }
    const now = this.now()
    if (now >= entry.cachedUntil || now > entry.session.expiresAt) {
      this.entries.delete(tokenHash)
      return null
    }
    return entry.session
  }

  async fill<T extends VerifiedSession | { ok: false }>(
    tokenHash: string,
    lookup: () => Promise<T>
  ): Promise<T> {
    const invalidatedHosts = new Set<string>()
    // Age from before the read, so a slow lookup cannot extend the staleness bound.
    const cachedUntil = this.now() + SESSION_CACHE_TTL_MS
    this.pendingLookups.add(invalidatedHosts)
    try {
      const result = await lookup()
      if (result.ok && !invalidatedHosts.has(result.hostFingerprint)) {
        this.store(tokenHash, { session: result, cachedUntil })
      }
      return result
    } finally {
      this.pendingLookups.delete(invalidatedHosts)
    }
  }

  invalidateHost(hostFingerprint: string): void {
    for (const invalidatedHosts of this.pendingLookups) {
      invalidatedHosts.add(hostFingerprint)
    }
    for (const [tokenHash, entry] of this.entries) {
      if (entry.session.hostFingerprint === hostFingerprint) {
        this.entries.delete(tokenHash)
      }
    }
  }

  private store(tokenHash: string, entry: Entry): void {
    this.entries.delete(tokenHash)
    this.entries.set(tokenHash, entry)
    if (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (oldest !== undefined) {
        this.entries.delete(oldest)
      }
    }
  }
}
