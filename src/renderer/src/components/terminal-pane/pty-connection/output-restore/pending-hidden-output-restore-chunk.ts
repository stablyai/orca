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
  /** See PtyDataMeta. */
  unstrippedData?: string
  /** See PtyDataMeta. */
  escapeBefore?: string
  /** Only the part that an image shows still waits here; the rest was handled when it arrived. */
  isShownPart?: true
  /** For the rest of a cut chunk: the unfinished escape that the cut-off part ends in. */
  cutEscapeTail?: string
}
