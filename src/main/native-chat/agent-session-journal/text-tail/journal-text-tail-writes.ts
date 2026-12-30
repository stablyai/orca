/** The worker applies the launch value before its first write and changes it between writes. */
export let JOURNAL_TEXT_TAIL_WRITES = true

export function setJournalTextTailWrites(enabled: boolean): void {
  JOURNAL_TEXT_TAIL_WRITES = enabled
}
