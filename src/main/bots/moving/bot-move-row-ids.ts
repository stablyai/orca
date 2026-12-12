// The ids a moved bot's rows get on the new computer, chosen before the import on the main side so
// the move's undo record can name them.
import { randomUUID } from 'node:crypto'

type Row = Record<string, unknown>

/** Fresh ids for each item and work row: the computer may still hold this bot's rows from before
 *  (a move back), and a uid or id is unique across all owners. */
export function botMoveNewRowIds(
  items: readonly Row[],
  work: readonly Row[]
): Record<string, string> {
  return Object.fromEntries(
    [...items.map((item) => item.uid), ...work.map((row) => row.id)].map((id) => [
      String(id),
      randomUUID()
    ])
  )
}
