import { trackDshImportOrder } from '#shared/agent-session/journal/agent-session-journal-dsh-results'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import type { JournalPayloadLimits } from '../item-lifecycle/journal-payload-bounds'
import { readLegacyImportTranscript } from './journal-legacy-transcript-stream'
import { createNewestItemWindow } from './journal-newest-item-window'
import { MAX_LEGACY_IMPORT_RETAINED_BYTES } from './journal-transcript-import-limits'
import { replacementItem } from './journal-replacement-items'

export type RecordIdImportResult =
  | { ok: true; items: JournalReplacementItem[]; sourceEmpty: boolean }
  | { ok: false; error: string; cause?: unknown }

/** A transcript's newest words, for an agent whose records carry stable ids: those ids are the
 *  journal's record ids. `observe` sees lines until it returns true; `validate` runs after them. */
export async function prepareRecordIdTranscriptImport(input: {
  agent: 'antigravity' | 'droid' | 'kimi' | 'dsh' | 'qoder-cn'
  sessionId: string
  filePath: string
  decode: (
    line: string,
    fallbackId: string
  ) => { recordId: string; message: NativeChatMessage } | null
  observe?: (line: string) => boolean
  validate?: () => Promise<void>
  salvageTrailingZstdError?: boolean
  signal?: AbortSignal
  limits: JournalPayloadLimits
  retainedBytes: number
}): Promise<RecordIdImportResult> {
  try {
    const retained = createNewestItemWindow(input.retainedBytes)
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
          const item = replacementItem(
            record.message,
            {
              provider: 'legacy',
              agent: input.agent,
              sessionId: input.sessionId,
              recordId: record.recordId
            },
            input.limits
          )
          observe?.(item.body)
          retained.push(item)
        }
        return null
      }
    )
    await input.validate?.()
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
