import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'

/** A fingerprinted byte window: the file's first bytes, or the bytes just before the offset. */
export type TranscriptWindow = { bytes: number; hash: string }

/** A parser fold at a line boundary, kept so a restarted scanner resumes a grown transcript. */
export type PersistedResumeSnapshot = {
  byteOffset: number
  // The transcript version this fold was cut from; the reader checks the file only grew since.
  mtimeMs: number
  sizeBytes: number | null
  head: TranscriptWindow
  // Ends at byteOffset, so an in-place edit near the end of the read prefix is caught too.
  tail: TranscriptWindow
  // The prefix digest's mid-stream state, so search cursors keep their proof after a restart.
  prefixHash: unknown
  state: unknown
}

export function parsePersistedResumeSnapshot(value: unknown): PersistedResumeSnapshot | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const { byteOffset, mtimeMs, sizeBytes, prefixHash, state } = value
  const head = readWindow(value.head)
  const tail = readWindow(value.tail)
  if (
    !isOffset(byteOffset) ||
    typeof mtimeMs !== 'number' ||
    (sizeBytes !== null && !isOffset(sizeBytes)) ||
    !head ||
    !tail ||
    head.bytes > byteOffset ||
    tail.bytes > byteOffset ||
    state === undefined
  ) {
    return undefined
  }
  return { byteOffset, mtimeMs, sizeBytes, head, tail, prefixHash: prefixHash ?? null, state }
}

function readWindow(value: unknown): TranscriptWindow | undefined {
  return isRecord(value) && isOffset(value.bytes) && typeof value.hash === 'string'
    ? { bytes: value.bytes, hash: value.hash }
    : undefined
}

function isOffset(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
