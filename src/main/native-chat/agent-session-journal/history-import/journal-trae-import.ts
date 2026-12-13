import type { JournalPayloadLimits } from '../item-lifecycle/journal-payload-bounds'
import { createCodexHistoryCollector } from './journal-codex-history'
import { readCodexLocalHistory } from '../../transcript-history/codex/codex-local-history'
import {
  adoptedTranscriptSourceObserver,
  type AdoptedTranscriptSource
} from './adopted-transcript-source'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { readCodexNonUserOrigin } from '../../../ai-vault/scanners/codex/session-scanner-codex-non-user-origin'
import { MAX_LEGACY_IMPORT_RECORD_BYTES } from './journal-legacy-transcript-stream'

export async function prepareTraeImport(
  sessionId: string,
  options: { filePath?: string; source?: AdoptedTranscriptSource; signal?: AbortSignal },
  limits: JournalPayloadLimits,
  retainedBytes: number
) {
  if (!options.filePath) {
    return { ok: false as const, error: `No transcript found for trae session ${sessionId}` }
  }
  try {
    const collector = createCodexHistoryCollector(sessionId, limits, retainedBytes, 'trae')
    const source = adoptedTranscriptSourceObserver({
      agent: 'trae',
      filePath: options.filePath,
      source: options.source ?? { providerSessionId: sessionId, workspaceCwd: '' },
      maxSourceBytes: MAX_LEGACY_IMPORT_RECORD_BYTES,
      signal: options.signal
    })
    let header = false
    const bytes = await readCodexLocalHistory({
      filePath: options.filePath,
      roots: options.source?.conversationStore ? [options.source.conversationStore] : undefined,
      rootPolicy: 'exact',
      visit: () => {},
      visitRecord: (descriptor) => {
        options.signal?.throwIfAborted()
        const record = descriptor.record
        if (record?.type === 'session_meta') {
          const meta = asRecord(record.payload)
          if (
            !meta ||
            meta.id !== (descriptor.selected ? sessionId : descriptor.segmentId) ||
            meta.model_provider !== 'trae' ||
            meta.history_mode !== 'paginated' ||
            readCodexNonUserOrigin(meta)
          ) {
            throw new Error('The saved TRAE conversation has an unsupported format or identity.')
          }
          if (descriptor.selected && !header) {
            header = true
            source.observe(JSON.stringify(record))
          }
        }
        collector.record(descriptor)
      }
    })
    if (!header) {
      throw new Error('The saved TRAE conversation is missing its session header.')
    }
    if (options.source) {
      await source.validate()
    }
    return {
      ok: true as const,
      items: collector.items(),
      sourceEmpty: bytes === 0,
      forkTipItemIds: collector.forkTipItemIds()
    }
  } catch (error) {
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : String(error),
      cause: error
    }
  }
}
