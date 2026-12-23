// Which chat last handed each chat work. Settled Runs are deleted after a day; a list of chats outlives them.
import { parseOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import type { ThreadParents } from '../../../../shared/rpc-contract/threads/thread-delegations-params'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { MessageInsert } from '../db/messages/message-insert'
import { storedRecipient } from '../dock/worker-dock-delegations'
import { workerDockSourceOfSession as rootOf } from '../dock/worker-dock-source'

/** Both sides are a chat's /clear root, or a terminal agent's pane key. */
export const CHAT_DELEGATION_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS chat_delegations (
  child  TEXT PRIMARY KEY,
  parent TEXT NOT NULL,
  at     INTEGER NOT NULL
);
`

type Link = { parent: string; at: number }

function linkOf(db: OrchestrationDb, child: string): Link | undefined {
  const row = db.db.prepare('SELECT parent, at FROM chat_delegations WHERE child = ?').get(child)
  return row && { parent: String(row.parent), at: Number(row.at) }
}

function* ancestorsOf(db: OrchestrationDb, chat: string): Generator<string> {
  const seen = new Set([chat])
  for (
    let link = linkOf(db, chat);
    link && !seen.has(link.parent);
    link = linkOf(db, link.parent)
  ) {
    seen.add(link.parent)
    yield link.parent
  }
}

/** Work sent up to a chat's own ancestor changes nothing, so the first chat stays on top and no cycle forms. */
function record(db: OrchestrationDb, childId: string, parentId: string, at: number): void {
  const child = rootOf(childId)
  const parent = rootOf(parentId)
  if (child === parent || [...ancestorsOf(db, parent)].includes(child)) {
    return
  }
  db.db
    .prepare(
      `INSERT INTO chat_delegations(child, parent, at) VALUES (?, ?, ?)
       ON CONFLICT(child) DO UPDATE SET parent = excluded.parent, at = excluded.at
       WHERE excluded.at >= chat_delegations.at`
    )
    .run(child, parent, at)
}

export function recordDispatchDelegation(
  db: OrchestrationDb,
  dispatchId: string,
  at = Date.now()
): void {
  const row = db.db
    .prepare(
      `SELECT COALESCE(d.assignee_orca_session_id, d.assignee_pane_key) AS child,
         COALESCE(d.creator_orca_session_id, d.creator_pane_key,
           c.assignee_orca_session_id, c.assignee_pane_key,
           r.coordinator_orca_session_id, r.coordinator_pane_key) AS parent
       FROM dispatch_contexts d
       LEFT JOIN dispatch_contexts c ON c.id = d.creator_dispatch_id
       LEFT JOIN runs r ON r.id = d.run_id
       WHERE d.id = ?`
    )
    .get(dispatchId)
  if (row?.child && row.parent) {
    record(db, String(row.child), String(row.parent), at)
  }
}

/** A handoff, or a bot's question; a worker's question to its coordinator delegates nothing. */
export function recordMailDelegation(
  db: OrchestrationDb,
  mail: MessageInsert,
  at = Date.now()
): void {
  const delegates =
    mail.type === 'handoff' || (mail.type === 'question' && mail.orcaAuthored === 'bot-request')
  if (!delegates || mail.delegation === false) {
    return
  }
  const parent = parseOrcaSessionAddress(mail.from) ?? mail.senderPaneKey
  const child = mail.addressedSession ?? storedRecipient(db, mail.to)
  if (parent && child) {
    record(db, child, parent, at)
  }
}

/** Each chat's nearest ancestor among `ids`, and when the chat itself was last handed work. */
export function readChatParents(db: OrchestrationDb, ids: readonly string[]): ThreadParents {
  const listed = new Map<string, string>()
  for (const id of ids) {
    const root = rootOf(id)
    listed.set(root, listed.get(root) ?? id)
  }
  const parents: ThreadParents = {}
  for (const id of ids) {
    const root = rootOf(id)
    const parent = ancestorsOf(db, root).find((chat) => listed.has(chat))
    if (parent) {
      parents[id] = { id: listed.get(parent)!, at: linkOf(db, root)!.at }
    }
  }
  return parents
}
