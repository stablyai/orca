import {
  isEquivalentPaneKey,
  paneKeyMatchSuffix,
  WORKER_TERMINAL_PANE_KEY_MATCH_SUFFIX_SQL
} from '../pane-key-match'
import type { OrchestrationDb } from '../orchestration-db'

type PaneResource = { id: string; owner_dispatch_id: string; pane_key: string }

const SELECT_PANE_RESOURCES_SQL =
  'SELECT id, owner_dispatch_id, pane_key FROM worker_terminal_resources'

/** Exact pane key first; a pane moved without its row being rekeyed still names the same leaf. */
export function findPaneResources(
  db: OrchestrationDb,
  paneKey: string,
  matchSql: string
): PaneResource[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this projection selects exactly the three columns the row type names.
  const exact = db.db
    .prepare(
      `${SELECT_PANE_RESOURCES_SQL} WHERE pane_key = ? AND ${matchSql} ORDER BY updated_at DESC`
    )
    .all(paneKey) as PaneResource[]
  if (exact.length > 0) {
    return exact
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this projection selects exactly the three columns the row type names.
  const candidates = db.db
    .prepare(
      `${SELECT_PANE_RESOURCES_SQL}
        WHERE ${matchSql} AND pane_key IS NOT NULL AND ${WORKER_TERMINAL_PANE_KEY_MATCH_SUFFIX_SQL} = ?
        ORDER BY updated_at DESC`
    )
    .all(paneKeyMatchSuffix(paneKey)) as PaneResource[]
  return candidates.filter((candidate) => isEquivalentPaneKey(candidate.pane_key, paneKey))
}
