type PendingOp = { seq: number; run: () => void }

/** Work that arrives before the readings store's first load: the newest records plus the latest delete per account. */
export class PendingReadingsOps {
  private seq = 0
  private records: PendingOp[] = []
  private readonly deletes = new Map<string, PendingOp>()

  constructor(private readonly maxRecords: number) {}

  addRecord(run: () => void): void {
    this.records.push({ seq: this.seq++, run })
    if (this.records.length > this.maxRecords) {
      this.records.shift()
    }
  }

  // A later delete of the same account wipes everything an earlier one did, so only the latest is kept.
  addDelete(accountKey: string, run: () => void): void {
    this.deletes.delete(accountKey)
    this.deletes.set(accountKey, { seq: this.seq++, run })
  }

  /** Removes and returns the queued work in arrival order. */
  drain(): (() => void)[] {
    const ops = [...this.records, ...this.deletes.values()].sort((a, b) => a.seq - b.seq)
    this.clear()
    return ops.map((op) => op.run)
  }

  clear(): void {
    this.records = []
    this.deletes.clear()
  }
}
