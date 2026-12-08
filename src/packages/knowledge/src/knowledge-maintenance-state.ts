import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { knowledgeScopeSchema } from '../../../shared/knowledge/knowledge-record'
import type SyncDatabase from '../../../main/sqlite/sync-database'

const result = lazyZodSchema(() =>
  z.strictObject({
    vaultId: z.uuid(),
    scope: knowledgeScopeSchema.optional(),
    state: z.enum(['completed', 'failed', 'skipped']),
    visited: z.number().int().nonnegative(),
    linked: z.number().int().nonnegative(),
    resumed: z.number().int().nonnegative(),
    ambiguous: z.number().int().nonnegative(),
    noSubject: z.number().int().nonnegative(),
    warning: z.string().max(1000).optional()
  })
)
const pass = lazyZodSchema(() =>
  z.strictObject({
    slot: z.number().int().nonnegative(),
    startedAt: z.number().int().nonnegative(),
    recovered: z.boolean(),
    finishedAt: z.number().int().nonnegative().optional(),
    targets: z.array(
      z.strictObject({
        botId: z.string().min(1).max(200),
        vaultId: z.uuid(),
        revision: z.number().int().positive(),
        scope: knowledgeScopeSchema,
        cursor: z.string().max(4000).optional(),
        pending: z.boolean().optional()
      })
    ),
    results: z.array(result)
  })
)
const state = lazyZodSchema(() =>
  z.strictObject({
    cron: z.string().min(1).max(200),
    timezone: z.string().min(1).max(100),
    nextSlot: z.number().int().nonnegative(),
    running: pass.nullable(),
    last: pass.nullable()
  })
)
export type KnowledgeMaintenanceStateValue = z.infer<typeof state>
export type KnowledgeMaintenancePass = z.infer<typeof pass>
export type KnowledgeMaintenanceResult = z.infer<typeof result>

export function migrateKnowledgeMaintenanceState(db: SyncDatabase, version: unknown): void {
  if (version === 1) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(
        'CREATE TABLE knowledge_maintenance (singleton INTEGER PRIMARY KEY CHECK(singleton=1), state TEXT); INSERT INTO knowledge_maintenance VALUES (1,NULL)'
      )
      db.prepare('UPDATE registry_identity SET version=2 WHERE version=1').run()
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } else if (version !== 2) {
    throw new Error('Knowledge registry schema is unrecognized; recovery review required')
  }
  db.prepare('SELECT singleton,state FROM knowledge_maintenance LIMIT 0').all()
}

export class KnowledgeMaintenanceState {
  constructor(private readonly db: SyncDatabase) {}

  read(): KnowledgeMaintenanceStateValue | null {
    const row = this.db.prepare('SELECT state FROM knowledge_maintenance WHERE singleton=1').get()
    if (!row) {
      throw new Error('Knowledge maintenance state disappeared; recovery review required')
    }
    return row.state === null ? null : state.parse(JSON.parse(String(row.state)))
  }

  write(value: KnowledgeMaintenanceStateValue): void {
    const result = this.db
      .prepare('UPDATE knowledge_maintenance SET state=? WHERE singleton=1')
      .run(JSON.stringify(state.parse(value)))
    if (Number(result.changes) !== 1) {
      throw new Error('Knowledge maintenance state disappeared; recovery review required')
    }
  }
}
