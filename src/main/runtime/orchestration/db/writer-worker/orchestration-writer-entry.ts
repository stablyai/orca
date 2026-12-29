import { parentPort } from 'node:worker_threads'
import Database from '../../../../sqlite/sync-database'
import { installWorkerSendLedger } from '../../../../worker-threads/worker-send-ledger'
import { errorMessage } from '../../../../../shared/errors/error-message'
import type {
  OrchestrationWriterRequest,
  OrchestrationWriterResponse
} from './orchestration-writer-protocol'

installWorkerSendLedger('orca-orchestration-db')

let opened: { path: string; db: Database.Database } | null = null

function connectionFor(path: string): Database.Database {
  if (opened?.path !== path) {
    try {
      opened?.db.close()
    } catch {
      // The next connection is still safe to open after a failed close.
    }
    opened = { path, db: new Database(path, { timeout: 5000 }) }
    opened.db.pragma('busy_timeout = 5000')
  }
  return opened.db
}

export function handleOrchestrationWrite(
  request: OrchestrationWriterRequest
): OrchestrationWriterResponse {
  try {
    const db = connectionFor(request.path)
    switch (request.write) {
      case 'saveBotChatWorkspaceLink': {
        const result = db
          .prepare(`INSERT INTO bot_chat_workspaces (bot_id, workspace_id, instance_id, chat_id) VALUES (?, ?, ?, ?)
            ON CONFLICT(bot_id, workspace_id) DO UPDATE SET instance_id = excluded.instance_id, chat_id = excluded.chat_id
            WHERE instance_id <> excluded.instance_id OR chat_id <> excluded.chat_id`)
          .run(
            request.args.botId,
            request.args.workspaceId,
            request.args.instanceId,
            request.args.chatId
          )
        return { id: request.id, ok: true, value: result.changes > 0 }
      }
      case 'removeBotChatWorkspaceLink': {
        const result = db
          .prepare(
            'DELETE FROM bot_chat_workspaces WHERE bot_id = ? AND workspace_id = ? AND chat_id = ?'
          )
          .run(request.args.botId, request.args.workspaceId, request.args.chatId)
        return { id: request.id, ok: true, value: result.changes > 0 }
      }
      case 'readBotChatWorkspaceLinks':
        return {
          id: request.id,
          ok: true,
          value: db
            .prepare(
              'SELECT workspace_id, instance_id, chat_id FROM bot_chat_workspaces WHERE bot_id = ? ORDER BY workspace_id'
            )
            .all(request.args.botId)
            .map((row) => ({
              workspaceId: String(row.workspace_id),
              instanceId: String(row.instance_id),
              chatId: String(row.chat_id)
            }))
        }
      case 'readLinkedBotIds':
        return {
          id: request.id,
          ok: true,
          value: db
            .prepare('SELECT DISTINCT bot_id FROM bot_chat_workspaces')
            .all()
            .map((row) => String(row.bot_id))
        }
      case 'hasPairedServerCards':
        return {
          id: request.id,
          ok: true,
          value:
            db
              .prepare(
                `SELECT 1 FROM paired_server_asks WHERE state = 'card' AND bot_id = ? LIMIT 1`
              )
              .get(request.args.botId) !== undefined
        }
    }
  } catch (error) {
    try {
      opened?.db.close()
    } catch {
      // Drop a failed connection so the next request can reopen it.
    }
    opened = null
    return { id: request.id, ok: false, error: errorMessage(error) }
  }
}

const port = parentPort
if (port) {
  port.on('message', (request: OrchestrationWriterRequest) => {
    port.postMessage(handleOrchestrationWrite(request))
  })
  port.on('close', () => {
    try {
      opened?.db.close()
    } catch {
      // Ignore close errors during worker retirement.
    }
    opened = null
  })
}
