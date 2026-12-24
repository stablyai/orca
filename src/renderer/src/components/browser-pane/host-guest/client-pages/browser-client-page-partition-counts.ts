/** How many retained pages hold a slot in each partition. */
export class BrowserClientPagePartitionCounts {
  private readonly counts = new Map<string, number>()

  get size(): number {
    return this.counts.size
  }

  get(partition: string): number {
    return this.counts.get(partition) ?? 0
  }

  take(partition: string): void {
    this.counts.set(partition, this.get(partition) + 1)
  }

  free(partition: string): void {
    const nextCount = (this.counts.get(partition) ?? 1) - 1
    if (nextCount > 0) {
      this.counts.set(partition, nextCount)
    } else {
      this.counts.delete(partition)
    }
  }
}
