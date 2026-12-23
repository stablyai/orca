import { scrubDeep } from '../redaction'
import type { Change } from './late-runs'
import type { Row } from './sync-row'

const AGENT_TEXT: Record<string, readonly string[]> = {
  tickets: ['title', 'body', 'reason'],
  messages: ['body'],
  events: ['data'],
  ticket_evaluations: ['requirements', 'summary']
}

/** A change queued by an engine from before redaction still holds what the agent printed. */
export function cleanChange(change: Change): Change {
  const fields = AGENT_TEXT[change.table_name] ?? []
  const clean = (row: Row): Row => ({
    ...row,
    ...Object.fromEntries(
      fields
        .filter((field) => field in row)
        .map((field) => [field, scrubDeep(row[field], Infinity)])
    )
  })
  // The old row too: it is compared with what central now holds.
  return {
    ...change,
    old_row: change.old_row && clean(change.old_row),
    new_row: clean(change.new_row)
  }
}
