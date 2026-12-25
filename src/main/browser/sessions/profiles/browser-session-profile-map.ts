import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'

/** Profiles by id, with lazy partition and session indexes invalidated on mutation. */
export class BrowserSessionProfileMap extends Map<string, BrowserSessionProfile> {
  private idsBySession: WeakMap<Electron.Session, string | null> | null = null
  private idsByPartition: Map<string, string> | null = null

  override set(id: string, profile: BrowserSessionProfile): this {
    this.idsByPartition = null
    this.idsBySession = null
    return super.set(id, profile)
  }

  override delete(id: string): boolean {
    this.idsByPartition = null
    this.idsBySession = null
    return super.delete(id)
  }

  override clear(): void {
    this.idsByPartition = null
    this.idsBySession = null
    super.clear()
  }

  invalidateSessionIndex(): void {
    this.idsBySession = null
  }

  idForSession(
    candidate: Electron.Session,
    fromPartition: (partition: string) => Electron.Session,
    isDeferred?: (partition: string) => boolean
  ): string | null {
    const cached = this.idsBySession?.get(candidate)
    if (cached !== undefined) {
      return cached
    }
    let id: string | null = null
    for (const profile of this.values()) {
      if (isDeferred?.(profile.partition)) {
        continue
      }
      if (fromPartition(profile.partition) === candidate) {
        id = profile.id
        break
      }
    }
    this.idsBySession ??= new WeakMap()
    this.idsBySession.set(candidate, id)
    return id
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
