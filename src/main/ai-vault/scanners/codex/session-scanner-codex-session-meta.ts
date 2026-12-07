import { extractString } from '../../../../shared/text/trimmed-string'
import { asRecord } from '../../parsing/session-record-fields'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'

export function threadCwd(payload: Record<string, unknown>, sessionId: string): string | null {
  // Resuming can change cwd without starting a turn; copied parent snapshots keep their owner.
  const owner = extractString(payload.thread_id)
  return owner && owner !== sessionId ? null : extractString(asRecord(payload.thread_settings)?.cwd)
}

export function extractCodexSessionMetadataTitle(payload: Record<string, unknown>): string | null {
  return (
    normalizeTitleText(extractString(payload.title) ?? '') ??
    normalizeTitleText(extractString(payload.thread_name) ?? '') ??
    normalizeTitleText(extractString(payload.threadName) ?? '')
  )
}
