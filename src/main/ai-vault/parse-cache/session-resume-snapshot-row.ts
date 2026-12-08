import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'

/** The leading bytes a resume point was cut from; a rewritten transcript changes them. */
export type TranscriptHead = { bytes: number; hash: string }

/** A parser fold at a line boundary, kept so a restarted scanner resumes a grown transcript. */
export type PersistedResumeSnapshot = {
  byteOffset: number
  // The row version this fold produced; a snapshot for any other version is ignored.
  mtimeMs: number
  sizeBytes: number | null
  head: TranscriptHead
  state: unknown
}

export function parsePersistedResumeSnapshot(value: unknown): PersistedResumeSnapshot | undefined {
  if (!isRecord(value) || !isRecord(value.head)) {
    return undefined
  }
  const { byteOffset, mtimeMs, sizeBytes, state } = value
  const { bytes, hash } = value.head
  if (
    !isOffset(byteOffset) ||
    typeof mtimeMs !== 'number' ||
    (sizeBytes !== null && !isOffset(sizeBytes)) ||
    !isOffset(bytes) ||
    bytes > byteOffset ||
    typeof hash !== 'string' ||
    state === undefined
  ) {
    return undefined
  }
  return { byteOffset, mtimeMs, sizeBytes, head: { bytes, hash }, state }
}

function isOffset(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
