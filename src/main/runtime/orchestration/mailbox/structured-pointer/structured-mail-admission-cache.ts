/** Pass-scoped cache of immutable sender provenance and fence-validated split card sources. */

import type {
  StructuredMailProvenanceCache,
  StructuredMailSourceResult
} from '../structured-mail/structured-mail-source'

export type StructuredMailAdmissionCache = {
  provenance: StructuredMailProvenanceCache
  split?: {
    sessionId: string
    mailboxHandle: string
    dispatchId: string | null
    fence: number
    sources: Map<string, StructuredMailSourceResult>
  }
}

export function takeSplitSource(
  cache: StructuredMailAdmissionCache,
  sessionId: string,
  mailboxHandle: string,
  dispatchId: string | null,
  fence: number,
  messageId: string
): StructuredMailSourceResult | undefined {
  const split = cache.split
  if (!split) {
    return undefined
  }
  if (
    split.sessionId !== sessionId ||
    split.mailboxHandle !== mailboxHandle ||
    split.dispatchId !== dispatchId ||
    split.fence !== fence
  ) {
    cache.split = undefined
    return undefined
  }
  const source = split.sources.get(messageId)
  split.sources.delete(messageId)
  return source
}
