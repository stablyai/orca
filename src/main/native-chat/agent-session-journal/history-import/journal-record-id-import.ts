import { trackDshImportOrder } from '#shared/agent-session/journal/agent-session-journal-dsh-results'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { errorMessage } from '#shared/errors/error-message'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import type { JournalPayloadLimits } from '../item-lifecycle/journal-payload-bounds'
import { readLegacyImportTranscript } from './journal-legacy-transcript-stream'
import { createNewestItemWindow } from './journal-newest-item-window'
import { MAX_LEGACY_IMPORT_RETAINED_BYTES } from './journal-transcript-import-limits'
import { replacementItem } from './journal-replacement-items'

export type RecordIdImportResult =
  | { ok: true; items: JournalReplacementItem[]; sourceEmpty: boolean }
  | { ok: false; error: string; cause?: unknown }

type RecordIdImportDerivedWindow = {
  insert: (recordId: string, message: NativeChatMessage) => void
  updateInPlace: (recordId: string, message: NativeChatMessage) => boolean
}

type RecordIdImportDerivedTracker = {
  onLine: (line: string, fallbackId: string, window: RecordIdImportDerivedWindow) => void
  onEvict?: (recordId: string) => void
  finalize?: (window: Pick<RecordIdImportDerivedWindow, 'updateInPlace'>) => void
}

/** A transcript's newest words, for an agent whose records carry stable ids: those ids are the
 *  journal's record ids. `observe` sees lines until it returns true; `validate` runs after them. */
export async function prepareRecordIdTranscriptImport(input: {
  agent: 'antigravity' | 'droid' | 'kimi' | 'dsh'
  sessionId: string
  filePath: string
  decode: (
    line: string,
    fallbackId: string
  ) => { recordId: string; message: NativeChatMessage } | null
  derived?: RecordIdImportDerivedTracker
  observe?: (line: string) => boolean
  validate?: () => Promise<void>
  salvageTrailingZstdError?: boolean
  signal?: AbortSignal
  limits: JournalPayloadLimits
  retainedBytes: number
}): Promise<RecordIdImportResult> {
  try {
    const retained = createNewestItemWindow(input.retainedBytes, (key) => {
      if (key.startsWith('derived:')) {
        input.derived?.onEvict?.(key.slice('derived:'.length))
      }
    })
    const toItem = (recordId: string, message: NativeChatMessage): JournalReplacementItem =>
      replacementItem(
        message,
        {
          provider: 'legacy',
          agent: input.agent,
          sessionId: input.sessionId,
          recordId
        },
        input.limits
      )
    const derivedWindow: RecordIdImportDerivedWindow = {
      insert: (recordId, message) =>
        retained.upsert(`derived:${recordId}`, toItem(recordId, message)),
      updateInPlace: (recordId, message) =>
        retained.updateInPlace(`derived:${recordId}`, toItem(recordId, message))
    }
    const observe =
      input.agent === 'dsh' ? trackDshImportOrder(MAX_LEGACY_IMPORT_RETAINED_BYTES) : undefined
    let decoded = 0
    let observed = !input.observe
    const { consumedBytes, salvaged } = await readLegacyImportTranscript(
      {
        filePath: input.filePath,
        codex: false,
        signal: input.signal,
        salvageTrailingZstdError: input.salvageTrailingZstdError
          ? () => observed && decoded > 0 && !input.signal?.aborted
          : undefined
      },
      (line, fallbackId) => {
        input.signal?.throwIfAborted()
        observed ||= input.observe?.(line) ?? true
        const record = input.decode(line, fallbackId)
        if (record) {
          decoded++
          const item = toItem(record.recordId, record.message)
          observe?.(item.body)
          retained.push(item)
        }
        input.derived?.onLine(line, fallbackId, derivedWindow)
        return null
      }
    )
    await input.validate?.()
    input.derived?.finalize?.(derivedWindow)
    return {
      ok: true,
      items: retained.items(),
      sourceEmpty: (!salvaged && consumedBytes === 0) || decoded === 0
    }
  } catch (error) {
    return {
      ok: false,
      error: errorMessage(error),
      cause: error
    }
  }
}
