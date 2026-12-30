export type PendingHiddenOutputRestoreChunk = {
  data: string
  seq?: number
  rawLength?: number
  midEscape?: true | 'unknown'
  /** How many host images had arrived when this chunk did. */
  imagesBefore?: number
  /** See PtyDataMeta. */
  coveredThroughSeq?: number
  /** See PtyDataMeta. */
  standInAfterImages?: number
}
