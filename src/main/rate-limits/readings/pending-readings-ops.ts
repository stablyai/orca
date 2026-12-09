import {
  normalizeUsageReadingAccountKey,
  sanitizeUsageReadingKeySegment
} from '../../../shared/agent-usage/rate-limits/usage-readings-types'

/** One account's readings across all windows, spelled like the host|provider|account prefix of a series key. */
export function readingsAccountKey(
  hostId: string,
  provider: string,
  accountKey: string | null
): string {
  return [hostId, provider, normalizeUsageReadingAccountKey(accountKey)]
    .map(sanitizeUsageReadingKeySegment)
    .join('|')
}

type PendingRecord = { seq: number; accountKey: string; run: () => void }

/**
 * Work that arrives before the readings store's first load. Deletes apply to the loaded history
 * first; records replay in order unless a later delete removed their account. Both are bounded.
 */
export class PendingReadingsOps {
  private seq = 0
  private records: PendingRecord[] = []
  private readonly deleteSeqByAccount = new Map<string, number>()
  private dropLoadedHistory = false

  constructor(
    private readonly maxRecords: number,
    private readonly maxDeletes: number
  ) {}

  addRecord(accountKey: string, run: () => void): void {
    this.records.push({ seq: this.seq++, accountKey, run })
    if (this.records.length > this.maxRecords) {
      this.records.shift()
    }
  }

  addDelete(accountKey: string): void {
    if (
      !this.deleteSeqByAccount.has(accountKey) &&
      this.deleteSeqByAccount.size >= this.maxDeletes
    ) {
      // Too many accounts to track: drop the loaded history and every earlier record instead.
      this.dropLoadedHistory = true
      this.records = []
      return
    }
    this.deleteSeqByAccount.set(accountKey, this.seq++)
  }

  /** Removes the queued work: deleted accounts (null = drop all loaded history) and records to replay. */
  drain(): { deletedAccounts: string[] | null; records: (() => void)[] } {
    const records = this.records
      .filter((r) => (this.deleteSeqByAccount.get(r.accountKey) ?? -1) < r.seq)
      .map((r) => r.run)
    const deletedAccounts = this.dropLoadedHistory ? null : [...this.deleteSeqByAccount.keys()]
    this.clear()
    return { deletedAccounts, records }
  }

  clear(): void {
    this.records = []
    this.deleteSeqByAccount.clear()
    this.dropLoadedHistory = false
  }
}
