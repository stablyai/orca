/** A journal row's identity and place: all a stall needs, not its payload. */
export type JournalRowRef = { itemId: string; sequence: number; sequenceIndex?: number }

export function journalRowRef({ itemId, sequence, sequenceIndex }: JournalRowRef): JournalRowRef {
  return { itemId, sequence, ...(sequenceIndex !== undefined ? { sequenceIndex } : {}) }
}

/** Journal order (where a row was created): its sequence, then its place in that batch. */
export function journalRowAfter(row: JournalRowRef, than: JournalRowRef): boolean {
  return row.sequence !== than.sequence
    ? row.sequence > than.sequence
    : (row.sequenceIndex ?? 0) > (than.sequenceIndex ?? 0)
}
