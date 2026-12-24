import { BoundedMap } from '../../../shared/collections/bounded-map'

/** Maps external background ids (e.g. OpenCode shellID) to handed-off call ids; active never evict. */
export class AcpBackgroundTaskAliases {
  private readonly active = new Map<string, string>()
  private readonly settled = new BoundedMap<string, string>({ maxEntries: 128 })
  /** Sized for the timeline's 128 settled + 128 expired blocks a late receipt can still promote. */
  private readonly unverifiable = new BoundedMap<string, string>({ maxEntries: 256 })

  link(externalId: string, taskId: string): void {
    this.active.set(externalId, taskId)
  }

  resolve(externalId: string): string | undefined {
    return (
      this.active.get(externalId) ??
      this.settled.peek(externalId) ??
      this.unverifiable.get(externalId)
    )
  }

  retire(taskId: string, unverifiable: boolean): void {
    const retained = unverifiable ? this.unverifiable : this.settled
    for (const source of [this.active, this.unverifiable]) {
      for (const [externalId, target] of source.entries()) {
        if (target === taskId) {
          source.delete(externalId)
          retained.set(externalId, target)
        }
      }
    }
  }

  clear(): void {
    this.active.clear()
    this.settled.clear()
    this.unverifiable.clear()
  }
}
