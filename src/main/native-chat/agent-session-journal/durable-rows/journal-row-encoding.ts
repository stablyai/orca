import type { JournalRow } from './journal-row-schema'

export function serializeJournalRow(row: JournalRow): string {
  return JSON.stringify(row)
}
