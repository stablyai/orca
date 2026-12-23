/** Accounts being removed, by ID, so no setup recreates the folder a removal deletes. */
export class WslAccountRemovalMarks {
  private readonly counts = new Map<string, number>()

  has(accountId: string): boolean {
    return this.counts.has(accountId)
  }

  async during<T>(accountId: string, run: () => Promise<T>): Promise<T> {
    this.counts.set(accountId, (this.counts.get(accountId) ?? 0) + 1)
    try {
      return await run()
    } finally {
      const left = (this.counts.get(accountId) ?? 1) - 1
      if (left > 0) {
        this.counts.set(accountId, left)
      } else {
        this.counts.delete(accountId)
      }
    }
  }
}
