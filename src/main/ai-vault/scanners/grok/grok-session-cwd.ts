import { extractString } from '#shared/text/trimmed-string'
import { asRecord } from '../../parsing/session-record-fields'

/** Scope discovery reads cwd from the summary without opening history. */
export function grokSessionCwd(summary: Record<string, unknown>): string | null {
  return extractString(asRecord(summary.info)?.cwd)
}
