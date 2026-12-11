import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'

/** Profiles by id, with partition and Electron.Session indexes invalidated on mutation. */
export class BrowserSessionProfileMap extends Map<string, BrowserSessionProfile> {
  private idsByPartition: Map<string, string> | null = null
  private idsBySession = new WeakMap<Electron.Session, string>()
  private readonly indexedSessionProfileIds = new Set<string>()

  override set(id: string, profile: BrowserSessionProfile): this {
    this.idsByPartition = null
    return super.set(id, profile)
  }

  override delete(id: string): boolean {
    this.idsByPartition = null
    this.indexedSessionProfileIds.delete(id)
    return super.delete(id)
  }

  override clear(): void {
    this.idsByPartition = null
    this.idsBySession = new WeakMap<Electron.Session, string>()
    this.indexedSessionProfileIds.clear()
    super.clear()
  }

  indexSession(profileId: string, sess: Electron.Session): void {
    this.idsBySession.set(sess, profileId)
    this.indexedSessionProfileIds.add(profileId)
  }

  idForSession(
    candidate: Electron.Session,
    fromPartition: (partition: string) => Electron.Session
  ): string | null {
    const cached = this.idsBySession.get(candidate)
    if (cached !== undefined) {
      return this.has(cached) ? cached : null
    }
    for (const profile of this.values()) {
      if (this.indexedSessionProfileIds.has(profile.id)) {
        continue
      }
      const sess = fromPartition(profile.partition)
      this.indexSession(profile.id, sess)
      if (sess === candidate) {
        return profile.id
      }
    }
    return null
  }

  idForPartition(partition: string): string | null {
    if (!this.idsByPartition) {
      const ids = new Map<string, string>()
      for (const profile of this.values()) {
        // The first profile listed with a partition owns it, as the scan this replaces found.
        if (!ids.has(profile.partition)) {
          ids.set(profile.partition, profile.id)
        }
      }
      this.idsByPartition = ids
    }
    return this.idsByPartition.get(partition) ?? null
  }
}
