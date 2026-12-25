/** The newest receipt per connection, so a clock rollback never makes a later delivery look older. */
export class ConnectionWatermarks {
  private readonly receivedAtByConnectionId = new Map<string, number>()

  /** When a report arriving now counts as received: later than its connection's last, and than `after`. */
  nextReceipt(connectionId: string | null | undefined, after?: number): number {
    const watermark = connectionId ? this.receivedAtByConnectionId.get(connectionId) : undefined
    return Math.max(Date.now(), (watermark ?? -1) + 1, (after ?? -1) + 1)
  }

  advance(connectionId: string | null | undefined, receivedAt: number): void {
    if (connectionId) {
      this.receivedAtByConnectionId.set(connectionId, receivedAt)
    }
  }

  /** Seeds ordering from disk even if the wall clock moved backward. */
  restore(connectionId: string, receivedAt: number): void {
    this.receivedAtByConnectionId.set(
      connectionId,
      Math.max(this.receivedAtByConnectionId.get(connectionId) ?? -1, receivedAt)
    )
  }

  clear(): void {
    this.receivedAtByConnectionId.clear()
  }
}
