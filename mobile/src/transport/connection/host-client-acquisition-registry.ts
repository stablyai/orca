/** Holder identity token: the registry only compares references, never reads fields. */
export type HostClientAcquisition = Record<string, never>

export class HostClientAcquisitionRegistry {
  // Value is true for active holders (host screen) and false for passive lists/tabs.
  private readonly acquisitions = new Map<string, Map<HostClientAcquisition, boolean>>()

  acquire(hostId: string, acquisition: HostClientAcquisition, passive = false): number {
    let holders = this.acquisitions.get(hostId)
    if (!holders) {
      holders = new Map()
      this.acquisitions.set(hostId, holders)
    }
    holders.set(acquisition, !passive)
    return holders.size
  }

  release(hostId: string, acquisition: HostClientAcquisition): number | null {
    const holders = this.acquisitions.get(hostId)
    if (!holders?.delete(acquisition)) {
      return null
    }
    if (holders.size === 0) {
      this.acquisitions.delete(hostId)
    }
    return holders.size
  }

  count(hostId: string): number {
    return this.acquisitions.get(hostId)?.size ?? 0
  }

  activeCount(hostId: string): number {
    const holders = this.acquisitions.get(hostId)
    if (!holders) {
      return 0
    }
    let active = 0
    for (const isActive of holders.values()) {
      if (isActive) {
        active += 1
      }
    }
    return active
  }

  clear(hostId: string): void {
    this.acquisitions.delete(hostId)
  }

  clearAll(): void {
    this.acquisitions.clear()
  }
}
