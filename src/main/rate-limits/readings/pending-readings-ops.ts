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
 * first; records replay in order unless a later delete removed their account. Records keep the
 * newest few per account for at most maxAccounts accounts, so one noisy account can't evict another.
 */
export class PendingReadingsOps {
  private seq = 0
  private records: PendingRecord[] = []
  private readonly recordCounts = new Map<string, number>()
  private readonly deleteSeqByAccount = new Map<string, number>()
  private dropLoadedHistory = false

  constructor(
    private readonly maxRecordsPerAccount: number,
    private readonly maxAccounts: number
  ) {}

  addRecord(accountKey: string, run: () => void): void {
    const count = this.recordCounts.get(accountKey) ?? 0
    if (count === 0 && this.recordCounts.size >= this.maxAccounts) {
      return
    }
    if (count >= this.maxRecordsPerAccount) {
      this.records.splice(
        this.records.findIndex((r) => r.accountKey === accountKey),
        1
      )
    } else {
      this.recordCounts.set(accountKey, count + 1)
    }
    this.records.push({ seq: this.seq++, accountKey, run })
  }

  addDelete(accountKey: string): void {
    if (
      !this.deleteSeqByAccount.has(accountKey) &&
      this.deleteSeqByAccount.size >= this.maxAccounts
    ) {
      // Too many accounts to hold: drop the loaded history and every earlier record instead.
      this.dropLoadedHistory = true
      this.records = []
      this.recordCounts.clear()
      return
    }
    this.deleteSeqByAccount.set(accountKey, this.seq++)
    if (this.recordCounts.delete(accountKey)) {
      this.records = this.records.filter((r) => r.accountKey !== accountKey)
    }
  }

  hasDeletes(): boolean {
    return this.dropLoadedHistory || this.deleteSeqByAccount.size > 0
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
    this.recordCounts.clear()
    this.deleteSeqByAccount.clear()
    this.dropLoadedHistory = false
  }
}
