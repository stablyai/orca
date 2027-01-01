import { stat } from 'node:fs/promises'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { antigravityConversationIdFromTranscriptPath } from '../../../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import { createAntigravityImportCollector } from '../../../antigravity/transcripts/antigravity-imported-turn-record'
import {
  decodeAntigravityTranscriptRecord,
  isAntigravityDiscardedAttemptRecord,
  isAntigravitySystemMessageRecord,
  startsNextAntigravityAttempt
} from '../../transcript-decoding/transcript-line-decoders-antigravity'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import type { JournalPayloadLimits } from '../item-lifecycle/journal-payload-bounds'
import { readLegacyImportTranscript } from './journal-legacy-transcript-stream'
import type { RecordIdImportResult } from './journal-record-id-import'
import { replacementItem } from './journal-replacement-items'
import { errorMessage } from '#shared/errors/error-message'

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
const dropPrepared = (key: string) => {
  clearTimeout(preparedImports.get(key)?.timer)
  preparedImports.delete(key)
}
const fileStamp = (p: string) =>
  stat(p, { bigint: true }).then(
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
  const { filePath, signal, cachePrepared } = options
  if (!filePath) {
    return { ok: false, error: `No transcript found for antigravity session ${sessionId}` }
  }
  if (antigravityConversationIdFromTranscriptPath(filePath) !== sessionId) {
    return {
      ok: false,
      error: 'The saved conversation does not match the requested provider identity.'
    }
  }
  const key = `${sessionId}\0${filePath}`
  const cached = !cachePrepared && !signal?.aborted ? preparedImports.get(key) : undefined
  if (cached) {
    dropPrepared(key)
    const stamp = await fileStamp(filePath)
    if (
      !signal?.aborted &&
      stamp === cached.stamp &&
      cached.limits === limits &&
      cached.retainedBytes === retainedBytes
    ) {
      return { ok: true, items: cached.items, sourceEmpty: false }
    }
  }
  const stamp = cachePrepared && !signal?.aborted ? await fileStamp(filePath) : null
  let prepared: RecordIdImportResult
  try {
    const collector = createAntigravityImportCollector(sessionId, retainedBytes)
    let decoded = 0
    // A failed step waits here, since the next record may discard it.
    let failedStep: { recordId: string; item: JournalReplacementItem } | null = null
    const recordItem = (item: JournalReplacementItem) => {
      decoded++
      collector.recordItem(item)
    }
    const recordFailedStep = () => {
      if (failedStep) {
        recordItem(failedStep.item)
      }
      failedStep = null
    }
    const { consumedBytes, salvaged } = await readLegacyImportTranscript(
      { filePath, codex: false, signal },
      (line) => {
        signal?.throwIfAborted()
        const record = parseJsonObject(line)
        if (!record) {
          return null
        }
        if (isAntigravityDiscardedAttemptRecord(record)) {
          failedStep = null
          return null
        }
        const entry = decodeAntigravityTranscriptRecord(record)
        // The same step written again replaces its earlier copy.
        if (startsNextAntigravityAttempt(record) && entry?.recordId !== failedStep?.recordId) {
          recordFailedStep()
        }
        if (isAntigravitySystemMessageRecord(record)) {
          collector.recordSystemMessage()
          return null
        }
        if (!entry) {
          return null
        }
        const item = replacementItem(
          entry.message,
          {
            provider: 'legacy',
            agent: 'antigravity',
            sessionId,
            recordId: entry.recordId
          },
          limits
        )
        if (entry.failed) {
          failedStep = { recordId: entry.recordId, item }
        } else {
          failedStep = null
          recordItem(item)
        }
        return null
      }
    )
    recordFailedStep()
    prepared = {
      ok: true,
      items: collector.items(),
      sourceEmpty: (!salvaged && consumedBytes === 0) || decoded === 0
    }
  } catch (error) {
    prepared = {
      ok: false,
      error: errorMessage(error),
      cause: error
    }
  }
  if (cachePrepared && !signal?.aborted && stamp && prepared.ok && prepared.items.length > 0) {
    dropPrepared(key)
    for (const oldest of preparedImports.keys()) {
      if (preparedImports.size < 4) {
        break
      }
      dropPrepared(oldest)
    }
    const timer = setTimeout(() => preparedImports.delete(key), 60_000)
    timer.unref?.()
    preparedImports.set(key, { items: prepared.items, stamp, limits, retainedBytes, timer })
  }
  return prepared
}
