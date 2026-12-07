import { stat } from 'node:fs/promises'
import { antigravityConversationIdFromTranscriptPath } from '../../../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import { decodeAntigravityTranscriptLine } from '../../transcript-decoding/transcript-line-decoders-antigravity'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import type { JournalPayloadLimits } from '../item-lifecycle/journal-payload-bounds'
import {
  prepareRecordIdTranscriptImport,
  type RecordIdImportResult
} from './journal-record-id-import'

const preparedImports = new Map<
  string,
  {
    items: JournalReplacementItem[]
    stamp: string
    limits: JournalPayloadLimits
    retainedBytes: number
    timer: ReturnType<typeof setTimeout>
  }
>()
const dropPrepared = (key: string): void => {
  clearTimeout(preparedImports.get(key)?.timer)
  preparedImports.delete(key)
}
const transcriptStamp = (filePath: string) =>
  stat(filePath, { bigint: true }).then(
    (s) => `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`,
    () => null
  )

/** An agy conversation's newest words from its transcript; agy step indexes are stable, so they
 *  are the journal's record ids. The transcript lives under the conversation's own folder, so
 *  that folder must name the conversation being adopted. */
export async function prepareAntigravityImport(
  sessionId: string,
  options: { filePath?: string; signal?: AbortSignal; cachePrepared?: boolean },
  limits: JournalPayloadLimits,
  retainedBytes: number
): Promise<RecordIdImportResult> {
  if (!options.filePath) {
    return { ok: false, error: `No transcript found for antigravity session ${sessionId}` }
  }
  if (antigravityConversationIdFromTranscriptPath(options.filePath) !== sessionId) {
    return {
      ok: false,
      error: 'The saved conversation does not match the requested provider identity.'
    }
  }
  const key = `${sessionId}\0${options.filePath}`
  const cached =
    !options.cachePrepared && !options.signal?.aborted ? preparedImports.get(key) : undefined
  if (cached) {
    dropPrepared(key)
    const stamp = await transcriptStamp(options.filePath)
    if (
      !options.signal?.aborted &&
      stamp !== null &&
      cached.stamp === stamp &&
      cached.limits === limits &&
      cached.retainedBytes === retainedBytes
    ) {
      return { ok: true, items: cached.items, sourceEmpty: false }
    }
  }
  const stamp =
    options.cachePrepared && !options.signal?.aborted
      ? await transcriptStamp(options.filePath)
      : null
  const result = await prepareRecordIdTranscriptImport({
    agent: 'antigravity',
    sessionId,
    filePath: options.filePath,
    decode: decodeAntigravityTranscriptLine,
    signal: options.signal,
    limits,
    retainedBytes
  })
  if (
    options.cachePrepared &&
    !options.signal?.aborted &&
    stamp !== null &&
    result.ok &&
    result.items.length > 0
  ) {
    dropPrepared(key)
    if (preparedImports.size >= 4) {
      const oldest = preparedImports.keys().next().value
      if (oldest !== undefined) {
        dropPrepared(oldest)
      }
    }
    const timer = setTimeout(() => preparedImports.delete(key), 60_000)
    timer.unref?.()
    preparedImports.set(key, { items: result.items, stamp, limits, retainedBytes, timer })
  }
  return result
}
