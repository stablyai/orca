// Overlay collections leave the live containers untouched until their transaction commits.

export type JournalEntryChange = {
  path: string
  key: unknown
  deleted: boolean
  reinsert: boolean
  value: unknown
}
