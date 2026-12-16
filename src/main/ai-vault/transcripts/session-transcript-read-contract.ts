import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { SessionParseResumePoint } from '../parse-cache/session-parse-cache-store'

export type TranscriptSessionEnrichment = {
  /** Complete consumer metadata before committing; the returned fold stays unmodified. */
  indexing?: boolean
  sessionForConsumers?: (session: AiVaultSession | null) => Promise<AiVaultSession | null>
}

export type TranscriptReadStats = {
  incremental: number
  fullParses: number
  // Count excluded transcripts separately from incremental reads; no bytes were consumed.
  earlyStopped: number
  bytesRead: number
}

export type ResumableTranscriptRead = {
  session: AiVaultSession | null
  resume: SessionParseResumePoint | null
}
