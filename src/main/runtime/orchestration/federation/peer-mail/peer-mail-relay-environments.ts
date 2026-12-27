import type { OrchestrationDb } from '../../db/orchestration-db'
import { listLiveRemoteRunLinkEnvironments } from '../../db/remote-owned/remote-run-links'
import { NOT_CLIENT_ENVIRONMENT_SQL } from '../client-asks/client-ask-environment'
import {
  PAIRED_SERVER_ASK_ENVIRONMENTS_SQL,
  PAIRED_SERVER_ASK_WANTS_SQL,
  PAIRED_SERVER_REPLIES_OWED_SQL
} from '../../db/federation/paired-server-asks-store'

/** Servers this Orca opened conversations with, has a link to that still needs reading or a cancel,
 *  or takes its agents' asks from. */
export function peerMailRelayEnvironments(db: OrchestrationDb): Set<string> {
  return new Set([
    ...db.peerMail.listHomePeerMailEnvironments(),
    ...listLiveRemoteRunLinkEnvironments(db),
    ...db.db
      .prepare(PAIRED_SERVER_ASK_ENVIRONMENTS_SQL)
      .all()
      .map((row) => String(row.environment_id))
  ])
}

// Every pull asks about one server only, so closed links' history never enters it: an index seek
// for a home conversation, then one per live link state, stopping at the first row. One equality
// per state, because an IN list builds a temporary set on every call.
const RELAY_OWN_WORK_SQL = `
SELECT 1 FROM peer_mail_conversations WHERE role = 'home' AND environment_id = ?1 AND ${NOT_CLIENT_ENVIRONMENT_SQL}
UNION ALL
SELECT 1 FROM remote_run_links WHERE environment_id = ?1 AND state = 'open'
UNION ALL
SELECT 1 FROM remote_run_links WHERE environment_id = ?1 AND state = 'cancel_owed'`

const RELAY_WANTS_SQL = `${RELAY_OWN_WORK_SQL}
UNION ALL
${PAIRED_SERVER_ASK_WANTS_SQL}
LIMIT 1`

// Work this Orca started there, or a reply it owes: the rest only listens for asks.
const RELAY_DIALS_SQL = `${RELAY_OWN_WORK_SQL}
UNION ALL
${PAIRED_SERVER_REPLIES_OWED_SQL}
LIMIT 1`

/** Whether a server's pull loop still has a reason to run; a store read error keeps it running. */
export function peerMailRelayWants(db: OrchestrationDb, environmentId: string): boolean {
  try {
    return db.db.prepare(RELAY_WANTS_SQL).get(environmentId) !== undefined
  } catch {
    return true
  }
}

/** Whether a pull must reach the server even when no connection is up; a pull that only listens for
 *  asks goes on a ready connection, so it never wakes an idle server. A read error dials. */
export function peerMailRelayDials(db: OrchestrationDb, environmentId: string): boolean {
  try {
    return db.db.prepare(RELAY_DIALS_SQL).get(environmentId) !== undefined
  } catch {
    return true
  }
}
