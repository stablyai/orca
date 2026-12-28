import { statSync } from 'node:fs'
import {
  JOURNAL_LEGACY_SOURCE_RECEIPT_VERSION,
  journalLegacyFileIdentityFromStat,
  journalLegacySourceReceiptOf,
  type JournalLegacySourceReceipt
} from './journal-legacy-source-receipt'

// The journal writer uses synchronous receipts; main reads them asynchronously.

/** Path stats avoid releasing another connection's process-wide SQLite locks on close. */
export function captureJournalLegacySourceReceipt(filename: string): JournalLegacySourceReceipt {
  try {
    const main = statSync(filename, { bigint: true, throwIfNoEntry: false })
    if (!main) {
      return journalLegacySourceReceiptOf(main)
    }
    return journalLegacySourceReceiptOf(
      journalLegacyFileIdentityFromStat(main),
      statSync(`${filename}-wal`, { bigint: true, throwIfNoEntry: false })
    )
  } catch {
    return { ...JOURNAL_LEGACY_SOURCE_RECEIPT_VERSION, disposition: 'uncertifiable' }
  }
}
