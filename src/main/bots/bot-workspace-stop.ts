import {
  cancelSessionWithTimeout,
  captureWorkspaceExit,
  persistStopProcessHandle
} from './workspace-stop-proof'
import {
  childSessions,
  isWorkspaceSessionIdle as idle,
  neverOpenedWorkspace,
  trackInstance,
  risk
} from './workspace-stop-inventory'
export { idle, neverOpenedWorkspace }
import { recordWorkspaceExitProof } from '../runtime/orchestration/db/bot-groups/bot-group-workspace-stops'
import { randomUUID } from 'node:crypto'
import {
  readBotGroupPermissionSessions,
  type BotGroupPermissionLookup
} from './bot-group-permission-sessions'
import { WORKSPACE_SESSION } from '../../shared/bots/bot-group'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrchestrationDbConnection } from '../runtime/orchestration/db/orchestration-db'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { requireStructuredHost } from './hosts/bot-structured-host'

type Host = StructuredAgentSessionHost

export async function stopWorkspaceSession(
  host: Host,
  sessionId: string,
  callerKey: string,
  batch?: { conn: OrchestrationDbConnection; ticket: string }
) {
  const store = host.deps.store
  const operation = mintAgentSessionOperationId(Date.now())
  const record = store.getRecord(sessionId)
  if (!record && batch && neverOpenedWorkspace(host, batch.conn, sessionId)) {
    return
  }
  const child = host.reads.workspaceStopChild?.(sessionId)
  const tracked = batch
    ? trackInstance(
        batch.conn,
        batch.ticket,
        sessionId,
        operation,
        record?.lease?.runtimeFence ?? -1,
        child?.startedFor
      )
    : undefined
  const fence = record?.lease?.runtimeFence
  if (
    !record ||
    !Number.isSafeInteger(fence) ||
    store.requireWritableRecord(sessionId).lease.runtimeFence !== fence
  ) {
    throw new BotFailureError('groupWorkspaceStopUnknown')
  }
  const proof = tracked
    ? captureWorkspaceExit(child, sessionId, operation, fence, tracked.scope)
    : undefined
  if (proof) {
    tracked?.bind(proof.generation)
    if (batch) {
      await persistStopProcessHandle(batch.conn, sessionId, fence, proof.generation, record, child)
    }
  }
  try {
    const result = await cancelSessionWithTimeout(
      host,
      callerKey,
      sessionId,
      operation,
      fence,
      Boolean(proof)
    )
    if (
      !result.ok ||
      !proof?.verified() ||
      !tracked ||
      result.value.cancelled !== true ||
      !idle(host, sessionId) ||
      store.getRecord(sessionId)?.lease.runtimeFence !== fence
    ) {
      throw new BotFailureError('groupWorkspaceStopUnknown')
    }
    tracked.confirm(proof.generation)
    if (batch) {
      recordWorkspaceExitProof(batch.conn, {
        sessionId,
        fence,
        generation: proof.generation,
        rootExited: true,
        workloadExited: true
      })
    }
    return result
  } finally {
    proof?.release()
  }
}

export async function stopWorkspaceSessions(
  host: Host,
  sessions: readonly string[],
  callerKey: string,
  conn: OrchestrationDbConnection,
  ticket: string
) {
  const settled = await Promise.allSettled(
    sessions.map((id) => stopWorkspaceSession(host, id, callerKey, { conn, ticket }))
  )
  if (settled.some((r) => r.status === 'rejected')) {
    throw risk(conn, ticket)
  }
}

type Runtime = Parameters<typeof requireStructuredHost>[0] &
  Parameters<typeof readBotGroupPermissionSessions>[0]

export function reserveWorkspaceStop(
  runtime: Runtime,
  botId: string,
  bot?: { permissionMode?: string },
  lookup: BotGroupPermissionLookup = readBotGroupPermissionSessions(runtime)
) {
  if (!bot || bot.permissionMode === 'full-access') {
    return
  }
  const conn = runtime.getExistingOrchestrationDbForReceipts?.()
  if (!conn) {
    if (lookup.byBotId.get(botId)?.length) {
      throw new BotFailureError('groupWorkspaceStopUnknown')
    }
    return
  }
  if (!conn.db) {
    throw new BotFailureError('groupWorkspaceStopUnknown')
  }
  // A readable but incomplete index is not proof of an empty workload.
  const known = lookup.byBotId.get(botId) ?? []
  const registered = conn.db.prepare(
    'SELECT 1 FROM bot_group_workspace_sessions WHERE session_id=? AND bot_id=?'
  )
  if (
    !lookup.readable ||
    known.some((id) => id.startsWith(WORKSPACE_SESSION) && !registered.get(id, botId))
  ) {
    conn.db
      .prepare('INSERT OR REPLACE INTO bot_workspace_uncertain VALUES(?,?)')
      .run(botId, randomUUID())
    throw new BotFailureError('groupWorkspaceStopUnknown')
  }
  return holdSessions(runtime, botId)
}

// One ticket seals all prior requests before the first asynchronous stop. A late result cannot clear a newer hold.
function holdSessions(runtime: Runtime, botId: string) {
  const conn = runtime.getExistingOrchestrationDbForReceipts?.()
  if (!conn) {
    throw new BotFailureError('groupWorkspaceStopUnknown')
  }
  const { db } = conn
  const ticket = randomUUID()
  const list = db
    .prepare(`SELECT session_id FROM bot_group_workspace_sessions s WHERE bot_id=?
 AND NOT EXISTS(SELECT 1 FROM bot_group_workspace_stops h WHERE h.session_id=s.session_id AND h.pending=0)`)
    .all(botId)
    .map((row) => String(row.session_id))
  if (!list.length) {
    if (db.prepare('SELECT 1 FROM bot_workspace_uncertain WHERE bot=?').get(botId)) {
      throw new BotFailureError('groupWorkspaceStopUnknown')
    }
    return
  }
  const mark =
    db.prepare(`INSERT INTO bot_group_workspace_stops(session_id,bot_id,ticket,pending) VALUES (?,?,?,1)
 ON CONFLICT(session_id) DO UPDATE SET ticket=excluded.ticket,pending=1`)
  db.exec('SAVEPOINT workspace_stop')
  try {
    for (const id of list) {
      mark.run(id, botId, ticket)
    }
    db.exec('RELEASE workspace_stop')
  } catch (e) {
    db.exec('ROLLBACK TO workspace_stop; RELEASE workspace_stop')
    throw e
  }
  const workers = childSessions(conn, list)
  return async () => {
    const host = await requireStructuredHost(runtime).catch(() => {
      throw new BotFailureError('groupWorkspaceStopUnknown')
    })
    const unopened = list.filter((id) => neverOpenedWorkspace(host, conn, id))
    await stopWorkspaceSessions(
      host,
      [...list, ...workers],
      `bot-group-stop:${botId}`,
      conn,
      ticket
    )
    return (
      mode: string | undefined,
      entries: Readonly<Record<string, unknown>>,
      lookup: BotGroupPermissionLookup
    ) => {
      if (
        !lookup.readable ||
        lookup.byBotId
          .get(botId)
          ?.some((id) => id.startsWith(WORKSPACE_SESSION) && entries[id] === null)
      ) {
        throw new BotFailureError('groupWorkspaceStopUnknown')
      }
      if (
        list.some((id) => {
          const record = host.deps.store.getRecord(id)
          return (
            record &&
            (!entries[id] ||
              record.permissionMode !== entries[id] ||
              (mode && entries[id] !== mode))
          )
        })
      ) {
        throw new BotFailureError('groupWorkspaceStopUnknown')
      }
      if (
        unopened.some((id) => !neverOpenedWorkspace(host, conn, id)) ||
        childSessions(conn, list).some((id) => !workers.includes(id)) ||
        [...list, ...workers].some((id) => !idle(host, id))
      ) {
        throw new BotFailureError('groupWorkspaceStopUnknown')
      }
      db.exec('SAVEPOINT workspace_retire')
      try {
        const changed = db
          .prepare(
            'UPDATE bot_group_workspace_stops SET pending=0 WHERE ticket=? AND bot_id=? AND pending=1'
          )
          .run(ticket, botId)
        if (Number(changed.changes) !== list.length) {
          throw new BotFailureError('groupWorkspaceStopUnknown')
        }
        db.prepare(`UPDATE bot_group_workspaces AS w SET revision=revision+1 WHERE target IS NOT NULL
       AND EXISTS (SELECT 1 FROM bot_group_workspace_sessions s JOIN bot_group_workspace_stops h USING(session_id)
       WHERE h.ticket=? AND s.group_id=w.group_id AND s.service_id=w.service_id AND s.revision=w.revision)`).run(
          ticket
        )
        db.prepare('DELETE FROM bot_workspace_uncertain WHERE bot=?').run(botId)
        db.exec('RELEASE workspace_retire')
      } catch (e) {
        db.exec('ROLLBACK TO workspace_retire; RELEASE workspace_retire')
        throw e
      }
    }
  }
}
