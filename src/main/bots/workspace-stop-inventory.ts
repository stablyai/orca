import { randomUUID } from 'node:crypto'
import type { OrchestrationDbConnection as Connection } from '../runtime/orchestration/db/orchestration-db'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { WORKSPACE_SESSION, WORKSPACE_WORKER } from '../../shared/bots/bot-group'

export function childSessions(conn: Connection, parents: readonly string[]) {
  const query = conn.db.prepare(
    'SELECT session_id FROM bot_group_workspace_workers WHERE parent_session_id=?'
  )
  const seen = new Set(parents)
  const descendants: string[] = []
  for (const id of seen) {
    for (const row of query.all(id)) {
      const child = String(row.session_id)
      if (seen.has(child)) {
        throw new BotFailureError('groupWorkspaceStopUnknown')
      }
      seen.add(child)
      descendants.push(child)
    }
  }
  return descendants
}

export function isWorkspaceSessionIdle(host: StructuredAgentSessionHost, id: string) {
  return (
    host.reads.hasLiveChild(id) === false &&
    host.reads.agentStarting(id) === false &&
    host.hasChildWorkOpen(id) === false
  )
}

/** An unused allocation has no process to cancel. Never infer that from a lost record.
 * Call only behind a room or permission hold, and recheck before releasing the hold. */
export function neverOpenedWorkspace(
  host: StructuredAgentSessionHost,
  conn: Connection,
  id: string
) {
  const store = host.deps.store
  if (
    !id.startsWith(WORKSPACE_SESSION) ||
    store.getRecord(id) ||
    store.getConversation(id) ||
    !isWorkspaceSessionIdle(host, id) ||
    store.isSessionUnreadable(id) !== false ||
    store.deletedChats.hasSession(id) !== false
  ) {
    return false
  }
  const { db } = conn
  const seat = db
    .prepare(`SELECT s.group_id, s.bot_id FROM bot_group_workspace_sessions s
    JOIN bot_workspace_unopened u USING(session_id,group_id,room_id,bot_id,member,service_id,revision)
    WHERE s.session_id=? AND NOT EXISTS(
      SELECT 1 FROM bot_group_workspace_workers w WHERE w.parent_session_id=s.session_id)`)
    .get(id)
  if (!seat) {
    return false
  }
  // A reserved non-recipient or settled preflight refusals only. A pending handoff,
  // receipt, or an operation not linked to its original post must remain blocked.
  return !db
    .prepare(`SELECT 1 FROM bot_group_messages m, json_each(m.record,'$.turns') t
    WHERE m.group_id=? AND json_extract(t.value,'$.sessionId')=? AND (
      json_extract(t.value,'$.botId') IS NOT ? OR
      coalesce(json_extract(t.value,'$.failure.code'),'') NOT IN ('groupWorkspaceReadOnly','groupWorkspaceUnknown') OR
      json_extract(t.value,'$.reply') IS NOT NULL OR
      NOT EXISTS (SELECT 1 FROM bot_group_operations o WHERE o.message_id=m.id
        AND o.operation_id=json_extract(t.value,'$.operationId')
        AND NOT EXISTS (SELECT 1 FROM bot_group_pending p WHERE p.operation_id=o.operation_id))
    ) LIMIT 1`)
    .get(seat.group_id, id, seat.bot_id)
}

export function roomHold({ db }: Connection, group: string, room: string, bot?: string) {
  const ticket = randomUUID()
  db.prepare('INSERT OR REPLACE INTO bot_workspace_room_holds VALUES(?,?,?,?)').run(
    group,
    room,
    bot ?? '',
    ticket
  )
  return ticket
}

export function releaseRoom({ db }: Connection, ticket: string) {
  if (
    Number(
      db.prepare('DELETE FROM bot_workspace_room_holds WHERE ticket=?').run(ticket).changes
    ) !== 1
  ) {
    throw new BotFailureError('groupWorkspaceStopUnknown')
  }
}

// Bind the stop to the original posted roots, not to the current workspace.
export function stopInstanceRoots({ db }: Connection, id: string, startedFor?: string) {
  const worker = id.startsWith(WORKSPACE_WORKER)
  const dispatch = worker
    ? db
        .prepare(`SELECT w.parent_session_id,w.dispatch_id,o.operation_id FROM bot_group_workspace_workers w
 JOIN bot_group_worker_operations o USING(dispatch_id) WHERE w.session_id=?`)
        .get(id)
    : undefined
  if (worker && !dispatch) {
    return
  }
  let parent = String(dispatch?.parent_session_id ?? id)
  const lineage = new Set([id])
  while (parent.startsWith(WORKSPACE_WORKER)) {
    if (lineage.has(parent)) {
      return
    }
    lineage.add(parent)
    const row = db
      .prepare(`SELECT parent_session_id,operation_id FROM bot_group_workspace_workers
      JOIN bot_group_worker_operations USING(dispatch_id) WHERE session_id=?`)
      .get(parent)
    if (!row || row.operation_id !== dispatch?.operation_id) {
      return
    }
    parent = String(row.parent_session_id)
  }
  const rows = db
    .prepare(`SELECT p.root_id,r.sequence,p.group_id,p.room_id,p.service_id,s.member,s.revision,
 json_extract(t.value,'$.operationId') AS operation FROM bot_group_workspace_sessions s
 JOIN bot_group_workspace_posts p ON p.group_id=s.group_id AND p.room_id=s.room_id AND p.service_id=s.service_id AND p.target=s.target
 JOIN bot_group_messages m ON m.id=p.message_id JOIN bot_group_messages r ON r.id=p.root_id,
 json_each(m.record,'$.turns') t
 WHERE s.session_id=? AND json_extract(t.value,'$.sessionId')=s.session_id AND json_extract(t.value,'$.botId')=s.bot_id
 AND (? IS NULL OR json_extract(t.value,'$.operationId')=?) ORDER BY r.sequence,m.sequence`)
    .all(parent, dispatch?.operation_id ?? null, dispatch?.operation_id ?? null)
  if (!worker && startedFor && !rows.some((row) => row.operation === startedFor)) {
    return
  }
  return rows.length ? JSON.stringify([parent, dispatch?.dispatch_id, rows]) : undefined
}

export function trackInstance(
  conn: Connection,
  ticket: string,
  id: string,
  operation: string,
  fence: number,
  startedFor?: string
) {
  const scope = stopInstanceRoots(conn, id, startedFor)
  const { db } = conn
  db.prepare(
    'INSERT INTO bot_workspace_stop_instances(ticket,session,operation,fence,roots) VALUES(?,?,?,?,?)'
  ).run(ticket, id, operation, fence, scope ?? null)
  return {
    scope: scope ? JSON.stringify([ticket, scope]) : '',
    bind(generation: string) {
      db.exec('SAVEPOINT bind_stop_instance')
      try {
        // Supersede only an earlier unconfirmed attempt for the exact same (ticket, session, generation).
        db.prepare(
          'DELETE FROM bot_workspace_stop_instances WHERE ticket=? AND session=? AND generation=? AND confirmed=0 AND operation<>?'
        ).run(ticket, id, generation, operation)
        db.prepare('UPDATE bot_workspace_stop_instances SET generation=? WHERE operation=?').run(
          generation,
          operation
        )
        db.exec('RELEASE bind_stop_instance')
      } catch (error) {
        db.exec('ROLLBACK TO bind_stop_instance; RELEASE bind_stop_instance')
        throw error
      }
    },
    confirm(generation: string) {
      if (!scope || stopInstanceRoots(conn, id, startedFor) !== scope) {
        throw new BotFailureError('groupWorkspaceStopUnknown')
      }
      db.exec('SAVEPOINT confirm_stop_instance')
      try {
        if (
          Number(
            db
              .prepare(`UPDATE bot_workspace_stop_instances SET confirmed=1
      WHERE session=? AND ticket=? AND generation=? AND operation=? AND confirmed=0 AND fence=? AND roots=?`)
              .run(id, ticket, generation, operation, fence, scope).changes
          ) !== 1
        ) {
          throw new BotFailureError('groupWorkspaceStopUnknown')
        }
        // Once this attempt is confirmed with full proof, retire prior unconfirmed attempts for the same instance & roots.
        db.prepare(
          'DELETE FROM bot_workspace_stop_instances WHERE ticket=? AND session=? AND roots=? AND confirmed=0 AND operation<>?'
        ).run(ticket, id, scope, operation)
        db.exec('RELEASE confirm_stop_instance')
      } catch (error) {
        db.exec('ROLLBACK TO confirm_stop_instance; RELEASE confirm_stop_instance')
        throw error
      }
    }
  }
}

export function confirmEndedInstance(
  conn: Connection,
  ticket: string,
  id: string,
  fence: number,
  generation: string
): boolean {
  const scope = stopInstanceRoots(conn, id)
  if (!scope) {
    return false
  }
  const { db } = conn
  db.exec('SAVEPOINT confirm_ended_stop_instance')
  try {
    const existing = db
      .prepare('SELECT 1 FROM bot_workspace_stop_instances WHERE ticket=? AND session=? LIMIT 1')
      .get(ticket, id)
    if (existing) {
      const changed = db
        .prepare(
          `UPDATE bot_workspace_stop_instances SET confirmed=1
           WHERE ticket=? AND session=? AND fence=? AND generation=? AND roots=? AND confirmed=0`
        )
        .run(ticket, id, fence, generation, scope)
      if (Number(changed.changes) < 1) {
        const already = db
          .prepare(
            'SELECT 1 FROM bot_workspace_stop_instances WHERE ticket=? AND session=? AND confirmed=1 LIMIT 1'
          )
          .get(ticket, id)
        if (!already) {
          db.exec('ROLLBACK TO confirm_ended_stop_instance; RELEASE confirm_ended_stop_instance')
          return false
        }
      }
      db.prepare(
        'DELETE FROM bot_workspace_stop_instances WHERE ticket=? AND session=? AND roots=? AND confirmed=0'
      ).run(ticket, id, scope)
    } else {
      // Late-spawned descendant discovered after initial stop: track and confirm atomically under the original ticket.
      db.prepare(
        'INSERT INTO bot_workspace_stop_instances(ticket,session,operation,fence,roots,generation,confirmed) VALUES(?,?,?,?,?,?,1)'
      ).run(ticket, id, randomUUID(), fence, scope, generation)
    }
    db.exec('RELEASE confirm_ended_stop_instance')
    return true
  } catch (error) {
    db.exec('ROLLBACK TO confirm_ended_stop_instance; RELEASE confirm_ended_stop_instance')
    throw error
  }
}
export function risk(conn: Connection, ticket: string) {
  const ids = conn.db
    .prepare(
      'SELECT session FROM bot_workspace_stop_instances WHERE ticket=? AND confirmed=0 ORDER BY session'
    )
    .all(ticket)
  if (!ids.length) {
    return new BotFailureError('groupWorkspaceStopUnknown')
  }
  return new BotFailureError('groupWorkspaceStillRunning', {
    instances: ids.map((row) => String(row.session)).join(', ')
  })
}
