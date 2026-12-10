import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import type { JournalPayloadLimits } from '../item-lifecycle/journal-payload-bounds'
import { createImportedForkTip, type ImportedForkTip } from './imported-fork-tip'
import { readLegacyImportTranscript } from './journal-legacy-transcript-stream'
import { createNewestItemWindow } from './journal-newest-item-window'
import { replacementItem } from './journal-replacement-items'

export type RecordIdImportResult =
  | { ok: true; items: JournalReplacementItem[]; sourceEmpty: boolean; forkTipItemIds?: string[] }
  | { ok: false; error: string; cause?: unknown }

/** A transcript's newest words, for an agent whose records carry stable ids: those ids are the
 *  journal's record ids. `observe` sees lines until it returns true; `validate` runs after them. */
export async function prepareRecordIdTranscriptImport(input: {
  agent: 'antigravity' | 'droid' | 'kimi' | 'dsh'
  sessionId: string
  filePath: string
  filePaths?: readonly string[]
  decode: (
    line: string,
    fallbackId: string,
    forkTip?: ImportedForkTip
  ) => { recordId: string; message: NativeChatMessage } | null
  observe?: (line: string) => boolean
  observeForkTip?: (tip: ImportedForkTip, line: string) => void
  trackForkTip?: boolean
  validate?: () => Promise<void>
  salvageTrailingZstdError?: boolean
  signal?: AbortSignal
  limits: JournalPayloadLimits
  retainedBytes: number
}): Promise<RecordIdImportResult> {
  try {
    const retained = createNewestItemWindow(input.retainedBytes)
    const forkTip = input.observeForkTip || input.trackForkTip ? createImportedForkTip() : undefined
    let decoded = 0
    let observed = !input.observe
    let totalConsumedBytes = 0
    let anySalvaged = false
    for (const filePath of input.filePaths ?? [input.filePath]) {
      const { consumedBytes, salvaged } = await readLegacyImportTranscript(
        {
          filePath,
          codex: false,
          signal: input.signal,
          salvageTrailingZstdError: input.salvageTrailingZstdError
            ? () => observed && decoded > 0 && !input.signal?.aborted
            : undefined
        },
        (line, fallbackId) => {
          input.signal?.throwIfAborted()
          observed ||= input.observe?.(line) ?? true
          if (forkTip) {
            input.observeForkTip?.(forkTip, line)
          }
          const record = input.decode(line, fallbackId, forkTip)
          if (record) {
            decoded++
            retained.push(
              replacementItem(
                record.message,
                {
                  provider: 'legacy',
                  agent: input.agent,
                  sessionId: input.sessionId,
                  recordId: record.recordId
                },
                input.limits
              )
            )
          }
          return null
        }
      )
      totalConsumedBytes += consumedBytes
      anySalvaged ||= Boolean(salvaged)
    }
    await input.validate?.()
    return {
      ok: true,
      items: retained.items(),
      sourceEmpty: (!anySalvaged && totalConsumedBytes === 0) || decoded === 0,
      ...(forkTip ? { forkTipItemIds: forkTip.settledItems() } : {})
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      cause: error
    }
  }
}
