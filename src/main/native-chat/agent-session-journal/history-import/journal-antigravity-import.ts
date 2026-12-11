import { stat } from 'node:fs/promises'
import { antigravityConversationIdFromTranscriptPath } from '../../../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { formatAntigravityFileStamp } from '../../../antigravity/antigravity-transcript-source-discovery'
import { decodeAntigravityTranscriptRecord } from '../../transcript-decoding/transcript-line-decoders-antigravity'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import type { JournalPayloadLimits } from '../item-lifecycle/journal-payload-bounds'
import { observeAntigravityForkTipRecord } from './imported-fork-tip'
import {
  prepareRecordIdTranscriptImport,
  type RecordIdImportResult
} from './journal-record-id-import'

const preparedImports = new Map<
  string,
  {
    items: JournalReplacementItem[]
    forkTipItemIds?: string[]
    stamp: string
    limits: JournalPayloadLimits
    retainedBytes: number
    timer: ReturnType<typeof setTimeout>
  }
>()
const dropPrepared = (key: string) => {
  clearTimeout(preparedImports.get(key)?.timer)
  preparedImports.delete(key)
}
const fileStamp = (p: string) =>
  stat(p, { bigint: true }).then(formatAntigravityFileStamp, () => null)

/** An agy conversation's newest words from its transcript; agy step indexes are stable, so they
 *  are the journal's record ids. The transcript lives under the conversation's own folder, so
 *  that folder must name the conversation being adopted. */
export async function prepareAntigravityImport(
  sessionId: string,
  options: {
    filePath?: string
    filePaths?: readonly string[]
    validate?: () => Promise<void>
    signal?: AbortSignal
    cachePrepared?: boolean
  },
  limits: JournalPayloadLimits,
  retainedBytes: number
): Promise<RecordIdImportResult> {
  const { filePaths, validate, signal, cachePrepared } = options
  const files = filePaths ?? (options.filePath ? [options.filePath] : [])
  const primaryPath = files[0]
  if (!primaryPath) {
    return { ok: false, error: `No transcript found for antigravity session ${sessionId}` }
  }
  if (files.some((path) => antigravityConversationIdFromTranscriptPath(path) !== sessionId)) {
    return {
      ok: false,
      error: 'The saved conversation does not match the requested provider identity.'
    }
  }
  const singleFile = files.length === 1 && !validate
  const key = `${sessionId}\0${primaryPath}`
  const cached =
    singleFile && !cachePrepared && !signal?.aborted ? preparedImports.get(key) : undefined
  if (cached) {
    dropPrepared(key)
    const stamp = await fileStamp(primaryPath)
    if (
      !signal?.aborted &&
      stamp === cached.stamp &&
      cached.limits === limits &&
      cached.retainedBytes === retainedBytes
    ) {
      return {
        ok: true,
        items: cached.items,
        sourceEmpty: false,
        ...(cached.forkTipItemIds ? { forkTipItemIds: cached.forkTipItemIds } : {})
      }
    }
  }
  const stamp =
    singleFile && cachePrepared && !signal?.aborted ? await fileStamp(primaryPath) : null
  const result = await prepareRecordIdTranscriptImport({
    agent: 'antigravity',
    sessionId,
    filePath: primaryPath,
    ...(files.length > 1 ? { filePaths: files } : {}),
    trackForkTip: true,
    decode: (line, _fallbackId, forkTip) => {
      const raw = parseJsonObject(line)
      if (forkTip) {
        observeAntigravityForkTipRecord(forkTip, raw, sessionId)
      }
      return raw ? decodeAntigravityTranscriptRecord(raw) : null
    },
    ...(validate ? { validate } : {}),
    signal,
    limits,
    retainedBytes
  })
  if (
    singleFile &&
    cachePrepared &&
    !signal?.aborted &&
    stamp &&
    result.ok &&
    result.items.length > 0
  ) {
    dropPrepared(key)
    for (const oldest of preparedImports.keys()) {
      if (preparedImports.size < 4) {
        break
      }
      dropPrepared(oldest)
    }
    const timer = setTimeout(() => preparedImports.delete(key), 60_000)
    timer.unref?.()
    preparedImports.set(key, {
      items: result.items,
      ...(result.forkTipItemIds ? { forkTipItemIds: result.forkTipItemIds } : {}),
      stamp,
      limits,
      retainedBytes,
      timer
    })
  }
  return result
}
