import { randomUUID } from 'node:crypto'
import type { OrchestrationDb } from './orchestration-db'
import { persistantRow, persistantRows } from './persistant-sql-rows'

export type PersistantKnowledge = {
  id: string
  scope: 'shared' | 'project'
  project: string | null
  kind: 'preference' | 'rule' | 'lesson' | 'decision'
  title: string
  body: string
  source: string | null
  revision: number
  createdAt: number
  updatedAt: number
  archivedAt: number | null
}

export const PERSISTANT_KNOWLEDGE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS persistant_knowledge (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK(scope IN ('shared','project')),
  project TEXT,
  kind TEXT NOT NULL CHECK(kind IN ('preference','rule','lesson','decision')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  source TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  archived_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_persistant_knowledge_scope_project
  ON persistant_knowledge(scope, project, updated_at DESC);
`

type KnowledgeRow = Omit<PersistantKnowledge, 'createdAt' | 'updatedAt'> & {
  created_at: number
  updated_at: number
  archived_at: number | null
}
function fromRow(row: KnowledgeRow): PersistantKnowledge {
  return {
    ...row,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at
  }
}

export type PersistantKnowledgeMethods = {
  createPersistantKnowledge(
    input: Omit<
      PersistantKnowledge,
      'id' | 'revision' | 'createdAt' | 'updatedAt' | 'archivedAt'
    > & {
      id?: string
    }
  ): PersistantKnowledge
  listPersistantKnowledge(project?: string | null, includeArchived?: boolean): PersistantKnowledge[]
  updatePersistantKnowledge(
    id: string,
    expectedRevision: number,
    patch: Partial<
      Pick<PersistantKnowledge, 'title' | 'body' | 'kind' | 'scope' | 'project' | 'source'>
    >
  ): PersistantKnowledge
  archivePersistantKnowledge(id: string, expectedRevision: number): PersistantKnowledge
}

export function attachPersistantKnowledgeStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    createPersistantKnowledge(
      this: OrchestrationDb,
      input: Parameters<PersistantKnowledgeMethods['createPersistantKnowledge']>[0]
    ) {
      const now = Date.now()
      const id = input.id ?? `knowledge:${randomUUID()}`
      this.db
        .prepare(
          'INSERT INTO persistant_knowledge (id,scope,project,kind,title,body,source,revision,created_at,updated_at) VALUES (?,?,?,?,?,?,?,0,?,?)'
        )
        .run(
          id,
          input.scope,
          input.project ?? null,
          input.kind,
          input.title,
          input.body,
          input.source ?? null,
          now,
          now
        )
      return fromRow(
        persistantRow<KnowledgeRow>(this, 'SELECT * FROM persistant_knowledge WHERE id=?', id)!
      )
    },
    listPersistantKnowledge(
      this: OrchestrationDb,
      project?: string | null,
      includeArchived = false
    ) {
      const archived = includeArchived ? '' : ' AND archived_at IS NULL'
      const rows =
        project === undefined
          ? persistantRows<KnowledgeRow>(
              this,
              `SELECT * FROM persistant_knowledge WHERE 1=1${archived} ORDER BY updated_at DESC`
            )
          : persistantRows<KnowledgeRow>(
              this,
              `SELECT * FROM persistant_knowledge WHERE (scope='shared' OR project IS ?)${archived} ORDER BY updated_at DESC`,
              project
            )
      return rows.map(fromRow)
    },
    updatePersistantKnowledge(
      this: OrchestrationDb,
      id: string,
      expectedRevision: number,
      patch: Parameters<PersistantKnowledgeMethods['updatePersistantKnowledge']>[2]
    ) {
      const current = persistantRow<KnowledgeRow>(
        this,
        'SELECT * FROM persistant_knowledge WHERE id=?',
        id
      )
      if (!current) {
        throw new Error('Unknown Persistant knowledge')
      }
      if (current.revision !== expectedRevision) {
        throw new Error('Persistant knowledge revision conflict')
      }
      const next = {
        ...fromRow(current),
        ...patch,
        revision: current.revision + 1,
        updatedAt: Date.now()
      }
      const result = this.db
        .prepare(
          'UPDATE persistant_knowledge SET scope=?,project=?,kind=?,title=?,body=?,source=?,revision=?,updated_at=? WHERE id=? AND revision=?'
        )
        .run(
          next.scope,
          next.project,
          next.kind,
          next.title,
          next.body,
          next.source,
          next.revision,
          next.updatedAt,
          id,
          expectedRevision
        )
      if (result.changes !== 1) {
        throw new Error('Persistant knowledge revision conflict')
      }
      return fromRow(
        persistantRow<KnowledgeRow>(this, 'SELECT * FROM persistant_knowledge WHERE id=?', id)!
      )
    },
    archivePersistantKnowledge(this: OrchestrationDb, id: string, expectedRevision: number) {
      const current = persistantRow<KnowledgeRow>(
        this,
        'SELECT * FROM persistant_knowledge WHERE id=?',
        id
      )
      if (!current) {
        throw new Error('Unknown Persistant knowledge')
      }
      if (current.revision !== expectedRevision) {
        throw new Error('Persistant knowledge revision conflict')
      }
      const now = Date.now()
      this.db
        .prepare(
          'UPDATE persistant_knowledge SET archived_at=?,revision=?,updated_at=? WHERE id=? AND revision=?'
        )
        .run(now, expectedRevision + 1, now, id, expectedRevision)
      return fromRow(
        persistantRow<KnowledgeRow>(this, 'SELECT * FROM persistant_knowledge WHERE id=?', id)!
      )
    }
  })
}
