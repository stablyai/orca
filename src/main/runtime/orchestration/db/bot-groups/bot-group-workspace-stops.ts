import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { BotFailureError } from '../../../../../shared/bots/bot-failure-copy'
import type { OrchestrationDbConnection } from '../orchestration-db'
import type { WorkspaceExecution } from './bot-group-workspace-authority'

export {
  isWorkspaceSessionRevoked,
  readVerifiedExitProof,
  readWorkspaceProcessHandle,
  recordWorkspaceExitProof,
  recordWorkspaceProcessHandle,
  resumeTicket,
  verifiedSource,
  type PersistedExitProofInput,
  type PersistedProcessHandle
} from './bot-group-workspace-resume-db'

/** Capture physical filesystem dev/ino of the launch directory at real session launch time (eliminates TOCTOU). */
export async function recordWorkspaceLaunchEntity(
  { db }: OrchestrationDbConnection,
  sessionId: string,
  launchDir: string
): Promise<void> {
  if (!sessionId || !launchDir) {
    return
  }
  try {
    if ((await realpath(launchDir)) !== launchDir) {
      return
    }
    const stats = await stat(launchDir, { bigint: true })
    if (!stats.isDirectory()) {
      return
    }
    db.prepare(
      'INSERT OR REPLACE INTO bot_workspace_launch_entities(session_id,path,device,inode) VALUES(?,?,?,?)'
    ).run(sessionId, launchDir, String(stats.dev), String(stats.ino))
  } catch {
    /* leave unrecorded if directory cannot be verified at launch */
  }
}

export function ensureStopTables({ db }: OrchestrationDbConnection) {
  db.exec(`CREATE TABLE IF NOT EXISTS bot_workspace_unopened(
 session_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, room_id TEXT NOT NULL, bot_id TEXT NOT NULL,
 member TEXT NOT NULL, service_id TEXT NOT NULL, revision INTEGER NOT NULL);
 CREATE TRIGGER IF NOT EXISTS bot_workspace_unopened_deleted AFTER DELETE ON bot_group_workspace_sessions BEGIN
 DELETE FROM bot_workspace_unopened WHERE session_id=OLD.session_id;
 END;
 CREATE TABLE IF NOT EXISTS bot_group_workspace_stops(
 session_id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, ticket TEXT NOT NULL, pending INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS bot_group_workspace_stop_owner ON bot_group_workspace_stops(bot_id,pending);
 CREATE TABLE IF NOT EXISTS bot_workspace_room_holds(
 group_id TEXT, room TEXT, bot TEXT, ticket TEXT UNIQUE, PRIMARY KEY(group_id,room,bot));
 CREATE TABLE IF NOT EXISTS bot_workspace_stop_instances(
 ticket TEXT NOT NULL,session TEXT NOT NULL,operation TEXT PRIMARY KEY,fence INTEGER NOT NULL,roots TEXT,generation TEXT,
 confirmed INTEGER NOT NULL DEFAULT 0,UNIQUE(ticket,session,generation));
 CREATE TABLE IF NOT EXISTS bot_workspace_resume(
 source_op TEXT PRIMARY KEY, root TEXT NOT NULL, source TEXT NOT NULL, ticket TEXT NOT NULL, approval TEXT UNIQUE NOT NULL,
 fresh TEXT UNIQUE NOT NULL, op TEXT UNIQUE, revision INTEGER NOT NULL, request TEXT NOT NULL, expiry INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS bot_workspace_receipts(
 operation TEXT PRIMARY KEY, turn_id TEXT NOT NULL, session_id TEXT NOT NULL, root TEXT NOT NULL,
 group_id TEXT NOT NULL, message TEXT NOT NULL, status TEXT NOT NULL,
 UNIQUE(session_id,turn_id));
 CREATE TABLE IF NOT EXISTS bot_workspace_restrictions(
 group_id TEXT NOT NULL, bot_id TEXT NOT NULL, ticket TEXT NOT NULL, pending INTEGER NOT NULL,
 PRIMARY KEY(group_id,bot_id));
 CREATE TABLE IF NOT EXISTS bot_workspace_restriction_tickets(
 ticket TEXT PRIMARY KEY, group_id TEXT NOT NULL, bot_id TEXT NOT NULL, pending INTEGER NOT NULL);
 CREATE UNIQUE INDEX IF NOT EXISTS bot_workspace_restriction_one_pending
 ON bot_workspace_restriction_tickets(group_id,bot_id) WHERE pending=1;
 INSERT OR IGNORE INTO bot_workspace_restriction_tickets(ticket,group_id,bot_id,pending)
 SELECT ticket,group_id,bot_id,pending FROM bot_workspace_restrictions;
 CREATE TABLE IF NOT EXISTS bot_workspace_exit_proofs(
 session_id TEXT NOT NULL, fence INTEGER NOT NULL, generation TEXT NOT NULL,
 root_exited INTEGER NOT NULL, workload_exited INTEGER NOT NULL,
 death_evidence_kind TEXT, outcome_lost INTEGER NOT NULL DEFAULT 0, recorded_at INTEGER NOT NULL,
 PRIMARY KEY(session_id,fence,generation));
 CREATE TABLE IF NOT EXISTS bot_workspace_process_handles(
 session_id TEXT NOT NULL, fence INTEGER NOT NULL, generation TEXT NOT NULL,
 pid INTEGER NOT NULL, pgid INTEGER NOT NULL, started_at TEXT NOT NULL, command TEXT NOT NULL,
 recorded_at INTEGER NOT NULL, PRIMARY KEY(session_id,fence,generation));
 CREATE TABLE IF NOT EXISTS bot_workspace_launch_entities(
 session_id TEXT PRIMARY KEY, path TEXT NOT NULL, device TEXT NOT NULL, inode TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS bot_workspace_revocations(session_id TEXT PRIMARY KEY, ticket TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS bot_workspace_uncertain(bot TEXT PRIMARY KEY,ticket TEXT NOT NULL);`)
}

/** Once creation starts a missing record can no longer prove that this seat never ran. */
export function claimWorkspaceOpening({ db }: OrchestrationDbConnection, sessionId: string) {
  const result = db.prepare('DELETE FROM bot_workspace_unopened WHERE session_id=?').run(sessionId)
  return Number(result.changes) === 1
}

export function assertWorkspacePostOpen(
  { db }: OrchestrationDbConnection,
  turns: readonly { botId: string }[],
  group: string,
  room: string,
  bound: boolean
) {
  const pending =
    db.prepare(`SELECT 1 FROM bot_workspace_room_holds WHERE group_id=? AND room=? AND (bot='' OR bot=?)
   UNION ALL SELECT 1 FROM bot_group_workspace_stops WHERE bot_id=? AND pending=1 AND ?
   UNION ALL SELECT 1 FROM bot_workspace_uncertain WHERE bot=? AND ?
   UNION ALL SELECT 1 FROM bot_workspace_restrictions WHERE group_id=? AND bot_id=? AND pending=1
   UNION ALL SELECT 1 FROM bot_workspace_restriction_tickets WHERE group_id=? AND bot_id=? AND pending=1`)
  if (
    turns.some((t) =>
      pending.get(
        group,
        room,
        t.botId,
        t.botId,
        Number(bound),
        t.botId,
        Number(bound),
        group,
        t.botId,
        group,
        t.botId
      )
    )
  ) {
    throw new BotFailureError('groupWorkspaceStopUnknown')
  }
}

export function assertWorkspaceOpen({ db }: OrchestrationDbConnection, route: WorkspaceExecution) {
  assertWorkspacePostOpen({ db }, [route], route.groupId, route.roomId, true)
  const row = db
    .prepare(
      'SELECT pending FROM bot_group_workspace_stops WHERE session_id=? OR (bot_id=? AND pending=1) ORDER BY pending DESC LIMIT 1'
    )
    .get(route.sessionId, route.botId)
  if (
    db.prepare('SELECT 1 FROM bot_workspace_revocations WHERE session_id=?').get(route.sessionId)
  ) {
    throw new BotFailureError('groupTurnInactive')
  }
  if (row) {
    throw new BotFailureError(row.pending ? 'groupWorkspaceStopUnknown' : 'groupTurnInactive')
  }
}

export function approvalSeat(
  { db }: OrchestrationDbConnection,
  id: string,
  group: string,
  thread: string | undefined,
  bot: string
) {
  const seat = db
    .prepare(`SELECT member FROM bot_group_workspace_sessions s WHERE session_id=? AND group_id=? AND room_id=? AND bot_id=?
 AND NOT EXISTS(SELECT 1 FROM bot_workspace_revocations WHERE session_id=s.session_id)
 AND NOT EXISTS(SELECT 1 FROM bot_workspace_restrictions x WHERE x.group_id=s.group_id AND x.bot_id=s.bot_id AND x.pending=1)
 AND NOT EXISTS(SELECT 1 FROM bot_workspace_restriction_tickets x WHERE x.group_id=s.group_id AND x.bot_id=s.bot_id AND x.pending=1)
 AND NOT EXISTS(SELECT 1 FROM bot_workspace_room_holds x WHERE x.group_id=s.group_id AND x.room=s.room_id AND (x.bot='' OR x.bot=s.bot_id))
 AND NOT EXISTS(SELECT 1 FROM bot_workspace_uncertain x WHERE x.bot=s.bot_id)
 AND NOT EXISTS(SELECT 1 FROM bot_group_workspace_stops h WHERE h.session_id=s.session_id OR (h.bot_id=s.bot_id AND h.pending=1))`)
    .get(id, group, thread ?? group, bot)
  return seat ? String(seat.member) : undefined
}

export function ensureWorkspaceTables({ db }: OrchestrationDbConnection) {
  db.exec(`CREATE TABLE IF NOT EXISTS bot_group_workspaces(
 service_id TEXT NOT NULL, group_id TEXT NOT NULL UNIQUE, revision INTEGER NOT NULL, target TEXT,
 PRIMARY KEY(service_id,group_id));
 CREATE TABLE IF NOT EXISTS bot_group_workspace_posts(
 message_id TEXT PRIMARY KEY,group_id TEXT NOT NULL,room_id TEXT NOT NULL,root_id TEXT NOT NULL,
 service_id TEXT NOT NULL, revision INTEGER NOT NULL,target TEXT,members TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS bot_group_workspace_posts_group ON bot_group_workspace_posts(group_id);
 CREATE TABLE IF NOT EXISTS bot_group_workspace_sessions(
 session_id TEXT PRIMARY KEY,service_id TEXT NOT NULL,group_id TEXT NOT NULL,room_id TEXT NOT NULL,
 bot_id TEXT NOT NULL,member TEXT NOT NULL,revision INTEGER NOT NULL,target TEXT NOT NULL,
 UNIQUE(group_id,room_id,bot_id,member,service_id,revision));
 CREATE TABLE IF NOT EXISTS bot_group_workspace_workers(
 session_id TEXT PRIMARY KEY, parent_session_id TEXT NOT NULL,dispatch_id TEXT NOT NULL UNIQUE);
 CREATE TABLE IF NOT EXISTS bot_group_worker_operations(
 dispatch_id TEXT PRIMARY KEY, operation_id TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS bot_group_worker_operation ON bot_group_worker_operations(operation_id);

 CREATE TRIGGER IF NOT EXISTS bot_group_workspace_deleted AFTER DELETE ON bot_groups BEGIN
 DELETE FROM bot_group_workspaces WHERE group_id=OLD.id;
 DELETE FROM bot_group_workspace_workers WHERE parent_session_id IN (SELECT session_id FROM bot_group_workspace_sessions WHERE group_id=OLD.id);
 DELETE FROM bot_group_workspace_sessions WHERE group_id=OLD.id;
 DELETE FROM bot_group_workspace_posts WHERE group_id=OLD.id;
 END;
 CREATE TRIGGER IF NOT EXISTS bot_group_workspace_post_deleted AFTER DELETE ON bot_group_messages BEGIN
 DELETE FROM bot_group_workspace_posts WHERE message_id=OLD.id;
 END;`)
  ensureStopTables({ db })
}

export function restrictSeats(
  { db }: OrchestrationDbConnection,
  groupId: string,
  restricted: readonly { botId: string }[]
) {
  const ticket = randomUUID()
  let work = false
  for (const { botId } of restricted) {
    const busy = db
      .prepare(
        `SELECT 1 FROM bot_workspace_restriction_tickets WHERE group_id=? AND bot_id=? AND pending=1
         UNION ALL SELECT 1 FROM bot_workspace_restrictions WHERE group_id=? AND bot_id=? AND pending=1 LIMIT 1`
      )
      .get(groupId, botId, groupId, botId)
    if (busy) {
      throw new Error('A previous permission change has not finished stopping tasks.')
    }
    const marked = db
      .prepare(
        `INSERT OR IGNORE INTO bot_workspace_revocations
          SELECT session_id,? FROM bot_group_workspace_sessions WHERE group_id=? AND bot_id=?`
      )
      .run(ticket, groupId, botId)
    if (Number(marked.changes) > 0) {
      work = true
      db.prepare(
        'INSERT INTO bot_workspace_restriction_tickets(ticket,group_id,bot_id,pending) VALUES(?,?,?,1)'
      ).run(ticket, groupId, botId)
      db.prepare('INSERT OR REPLACE INTO bot_workspace_restrictions VALUES(?,?,?,1)').run(
        groupId,
        botId,
        ticket
      )
      db.prepare(
        'UPDATE bot_workspace_resume SET expiry=0,approval=ticket||source_op WHERE op IS NULL AND source IN (SELECT session_id FROM bot_workspace_revocations WHERE ticket=?)'
      ).run(ticket)
    }
  }
  return work ? ticket : undefined
}
