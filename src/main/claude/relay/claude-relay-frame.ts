import { isPlainRecord } from '#shared/validation/plain-record'

export type ClaudeRelayFrame = Record<string, unknown>

/** The JSON object on a relayed line, or null when the line holds anything else. */
export function parseClaudeRelayFrame(line: string): ClaudeRelayFrame | null {
  try {
    const frame: unknown = JSON.parse(line)
    return isPlainRecord(frame) ? frame : null
  } catch {
    return null
  }
}
