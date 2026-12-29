import type {
  OwnerMessage,
  OwnerMessageKind,
  OwnerMessageList
} from '#shared/owner-messages/owner-message'
import {
  isSameAgentProcess,
  readAgentProcessIdentity,
  type AgentProcessIdentity
} from '#shared/agent-status/process/agent-process-presence'
import { generateId } from '../generated-id'
import { OrchestrationStore } from '../orchestration-store'

export type OwnerMessageAuthor = Pick<OwnerMessage, 'worktreeId' | 'paneKey' | 'orcaSessionId'> & {
  processIncarnation: string | null
  hostScope: string | null
  agentProcess: AgentProcessIdentity | null
}

export const OWNER_MESSAGE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS open_owner_messages (
  id              TEXT PRIMARY KEY,
  kind            TEXT NOT NULL CHECK(kind IN ('question', 'note')),
  worktree_id     TEXT,
  pane_key        TEXT,
  orca_session_id TEXT,
  title           TEXT NOT NULL,
  body            TEXT NOT NULL DEFAULT '',
  created_at      INTEGER NOT NULL,
  agent           TEXT,
  model           TEXT,
  asker_incarnation TEXT,
  asker_host_scope  TEXT,
  asker_process     TEXT
);
CREATE INDEX IF NOT EXISTS idx_open_owner_messages_created ON open_owner_messages(created_at);
CREATE INDEX IF NOT EXISTS idx_open_owner_messages_asker ON open_owner_messages(asker_incarnation);
CREATE INDEX IF NOT EXISTS idx_open_owner_messages_session ON open_owner_messages(orca_session_id);
`

const COLUMNS = `id, kind, worktree_id AS worktreeId, pane_key AS paneKey,
  orca_session_id AS orcaSessionId, title, body, created_at AS createdAt, agent, model`

const isSameAgent = (author: OwnerMessageAuthor, askerProcess: string | null): boolean => {
  const asker = readAgentProcessIdentity(askerProcess)
  return !asker || !author.agentProcess || isSameAgentProcess(asker, author.agentProcess)
}

export class OwnerMessageStore extends OrchestrationStore {
  listOf(author: OwnerMessageAuthor, kind: OwnerMessageKind | null): OwnerMessage[] {
    const rows = this.db
      .prepare(
        `SELECT ${COLUMNS}, asker_process AS askerProcess FROM open_owner_messages
         WHERE (? IS NULL OR kind = ?)
           AND (orca_session_id = ? OR (asker_incarnation = ? AND asker_host_scope = ?))
         ORDER BY created_at, rowid`
      )
      .all(kind, kind, author.orcaSessionId, author.processIncarnation, author.hostScope)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COLUMNS aliases every OwnerMessage field.
    return (rows as (OwnerMessage & { askerProcess: string | null })[]).flatMap(
      ({ askerProcess, ...message }) =>
        message.orcaSessionId !== null || isSameAgent(author, askerProcess) ? [message] : []
    )
  }

  add(
    author: OwnerMessageAuthor,
    message: Pick<OwnerMessage, 'kind' | 'title' | 'body' | 'agent' | 'model'>,
    openLimit: number
  ): OwnerMessage | null {
    if (this.listOf(author, null).length >= openLimit) {
      return null
    }
    const added: OwnerMessage = {
      id: generateId(message.kind),
      worktreeId: author.worktreeId,
      paneKey: author.paneKey,
      orcaSessionId: author.orcaSessionId,
      ...message,
      createdAt: Date.now()
    }
    this.db
      .prepare(
        `INSERT INTO open_owner_messages
           (id, kind, worktree_id, pane_key, orca_session_id, title, body, created_at, agent, model,
            asker_incarnation, asker_host_scope, asker_process)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        added.id,
        added.kind,
        added.worktreeId,
        added.paneKey,
        added.orcaSessionId,
        added.title,
        added.body,
        added.createdAt,
        added.agent,
        added.model,
        author.processIncarnation,
        author.hostScope,
        author.agentProcess ? JSON.stringify(author.agentProcess) : null
      )
    return added
  }

  listOpen(maxBytes: number): OwnerMessageList {
    const messages: OwnerMessage[] = []
    let bytes = 0
    let open = 0
    const rows = this.db
      .prepare(
        `SELECT ${COLUMNS}, (SELECT COUNT(*) FROM open_owner_messages) AS openCount
         FROM open_owner_messages ORDER BY created_at DESC, rowid DESC`
      )
      .iterate()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COLUMNS aliases every OwnerMessage field.
    for (const { openCount, ...message } of rows as Iterable<
      OwnerMessage & { openCount: number }
    >) {
      open = Number(openCount)
      bytes += Buffer.byteLength(JSON.stringify(message))
      if (bytes > maxBytes) {
        break
      }
      messages.push(message)
    }
    return { messages, omitted: open - messages.length }
  }

  remove(ids: readonly string[]): number {
    return Number(
      this.db
        .prepare('DELETE FROM open_owner_messages WHERE id IN (SELECT value FROM json_each(?))')
        .run(JSON.stringify(ids)).changes
    )
  }

  removeOwn(author: OwnerMessageAuthor, kind: OwnerMessageKind, id: string): boolean {
    return (
      this.listOf(author, kind).some((message) => message.id === id) &&
      this.db.prepare('DELETE FROM open_owner_messages WHERE id = ?').run(id).changes === 1
    )
  }
}
