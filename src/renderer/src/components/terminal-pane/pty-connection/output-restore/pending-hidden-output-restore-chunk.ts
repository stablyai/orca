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
  unstrippedData?: string
  /** For the rest of a cut chunk: the unfinished escape that the cut-off part ends in. */
  cutEscapeTail?: string
}
