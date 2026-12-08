import { assertKnowledgeSourcePredecessor } from './knowledge-source'
import { KnowledgeUploadStore } from './knowledge-upload-store'
import { migrateKnowledgeUploads } from './knowledge-upload-schema'
import type SyncDatabase from '../../../main/sqlite/sync-database'
import {
  knowledgeManifestSchema,
  knowledgePublicationSchema,
  knowledgePublicationReceiptSchema,
  type KnowledgeManifest,
  type KnowledgePublication,
  type KnowledgePublicationReceipt
} from '../../../shared/knowledge/knowledge-publication'
import type { KnowledgeScope } from '../../../shared/knowledge/knowledge-record'
import { knowledgeDigest } from './knowledge-record-codec'
import { assertKnowledgeGuardRestoration } from './knowledge-publication-guards'

const SCHEMA = `
CREATE TABLE knowledge_schema (version INTEGER NOT NULL);
INSERT INTO knowledge_schema VALUES (1);
CREATE TABLE checkpoint (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), manifest TEXT NOT NULL);
CREATE TABLE publications (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL UNIQUE,
  operation TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  scope TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','published','conflicted')),
  plan TEXT NOT NULL,
  receipt TEXT NOT NULL
);
CREATE TABLE lifecycle_guards (scope TEXT NOT NULL, id TEXT NOT NULL, state TEXT NOT NULL, PRIMARY KEY(scope,id));
CREATE TABLE git_outbox (sequence INTEGER PRIMARY KEY REFERENCES publications(sequence), plan TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending');
CREATE TABLE publication_conflicts (request_id TEXT PRIMARY KEY REFERENCES publications(request_id), path TEXT NOT NULL, displaced_base64 TEXT);
CREATE TABLE partitions (scope TEXT PRIMARY KEY, state TEXT NOT NULL, identity TEXT);
`

function scopeKey(scope: KnowledgeScope): string {
  return scope.visibility === 'private' ? 'private' : `conversations/${scope.sessionId}`
}

function manifestText(manifest: KnowledgeManifest): string {
  const value = knowledgeManifestSchema.parse(manifest)
  return JSON.stringify({
    format: value.format,
    vaultId: value.vaultId,
    generation: value.generation,
    publicationId: value.publicationId
  })
}

export class KnowledgePublicationJournal {
  readonly uploads: KnowledgeUploadStore
  constructor(private readonly db: SyncDatabase) {
    const version = db.prepare('SELECT version FROM knowledge_schema').get()?.version
    migrateKnowledgeUploads(db, version)
    this.uploads = new KnowledgeUploadStore(db)
  }

  static initialize(db: SyncDatabase, manifest: KnowledgeManifest): KnowledgePublicationJournal {
    const initial = manifestText(manifest)
    if (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .get()
    ) {
      throw new Error('Refusing to initialize existing Knowledge state')
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(SCHEMA)
      db.prepare('INSERT INTO checkpoint VALUES (1, ?)').run(initial)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    return new KnowledgePublicationJournal(db)
  }

  private transaction<T>(run: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = run()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  assertCheckpoint(expected: KnowledgeManifest): void {
    const observed = this.db
      .prepare('SELECT manifest FROM checkpoint WHERE singleton=1')
      .get()?.manifest
    if (observed !== manifestText(expected)) {
      throw new Error('Knowledge vault checkpoint mismatch; recovery review required')
    }
  }

  assertReadable(): void {
    if (
      this.db
        .prepare("SELECT request_id FROM publications WHERE state != 'published' LIMIT 1")
        .get()
    ) {
      throw new Error('Knowledge publication pending or conflicted; no partial catalog returned')
    }
  }

  mutation(
    requestId: string
  ): { plan: KnowledgePublication; receipt: KnowledgePublicationReceipt } | null {
    const row = this.db
      .prepare('SELECT plan, receipt, state FROM publications WHERE request_id=?')
      .get(requestId)
    if (!row) {
      return null
    }
    const plan = knowledgePublicationSchema.parse(JSON.parse(String(row.plan)))
    const receipt = knowledgePublicationReceiptSchema.parse(JSON.parse(String(row.receipt)))
    if (
      receipt.requestId !== requestId ||
      plan.requestId !== requestId ||
      receipt.operation !== plan.operation ||
      receipt.agentId !== plan.agentId ||
      JSON.stringify(receipt.source) !== JSON.stringify(plan.source) ||
      receipt.state !== row.state
    ) {
      throw new Error('Knowledge publication state is inconsistent; recovery review required')
    }
    return { plan, receipt }
  }

  accept(value: KnowledgePublication, now: string): KnowledgePublicationReceipt {
    const plan = knowledgePublicationSchema.parse(value)
    if (
      plan.operation !== 'attach' &&
      this.db
        .prepare('SELECT request_id FROM knowledge_uploads WHERE request_id=?')
        .get(plan.requestId)
    ) {
      throw new Error('Knowledge request ID already belongs to a retained upload')
    }
    const paths = new Set<string>()
    for (const change of plan.changes) {
      if (
        paths.has(change.path) ||
        /[\\\0:]/.test(change.path) ||
        change.path.split('/').some((segment) => !segment || segment === '.' || segment === '..') ||
        (change.path !== 'vault.json' && !change.path.startsWith(`${scopeKey(plan.scope)}/`))
      ) {
        throw new Error('Knowledge publication contains a duplicate or unauthorized path')
      }
      paths.add(change.path)
      if (
        (change.beforeBytesBase64 === null) !== (change.beforeHash === null) ||
        (change.beforeBytesBase64 !== null &&
          knowledgeDigest(Buffer.from(change.beforeBytesBase64, 'base64')) !== change.beforeHash)
      ) {
        throw new Error('Knowledge publication original bytes do not match their hash')
      }
    }
    if (
      plan.before.vaultId !== plan.after.vaultId ||
      plan.after.generation !== plan.before.generation + 1 ||
      plan.before.publicationId === plan.after.publicationId
    ) {
      throw new Error('Invalid Knowledge publication checkpoint transition')
    }
    assertKnowledgeGuardRestoration(plan, (id) => this.mutation(id))
    const text = JSON.stringify(plan)
    return this.transaction(() => {
      const existing = this.db
        .prepare('SELECT plan, receipt FROM publications WHERE request_id=?')
        .get(plan.requestId)
      if (existing) {
        if (existing.plan !== text) {
          throw new Error('Knowledge request ID was already used for a different publication')
        }
        return knowledgePublicationReceiptSchema.parse(JSON.parse(String(existing.receipt)))
      }
      this.assertReadable()
      this.assertCheckpoint(plan.before)
      const source = assertKnowledgeSourcePredecessor(this.db, this, plan)
      if (source?.state === 'unchanged') {
        throw new Error('Knowledge source is already published; reuse its receipt')
      }
      const receipt = knowledgePublicationReceiptSchema.parse({
        requestId: plan.requestId,
        operation: plan.operation,
        state: 'pending',
        at: now,
        agentId: plan.agentId,
        ...(plan.source ? { source: plan.source } : {}),
        ...(plan.items ? { items: plan.items } : {}),
        ...(plan.impact ? { impact: plan.impact } : {}),
        ...(plan.undoOfRequestId ? { undoOfRequestId: plan.undoOfRequestId } : {}),
        git: { state: 'pending' }
      })
      this.db
        .prepare(
          'INSERT INTO publications(request_id,operation,payload_hash,scope,state,plan,receipt) VALUES (?,?,?,?,?,?,?)'
        )
        .run(
          plan.requestId,
          plan.operation,
          plan.payloadHash,
          scopeKey(plan.scope),
          'pending',
          text,
          JSON.stringify(receipt)
        )
      return receipt
    })
  }

  acknowledge(requestId: string): KnowledgePublicationReceipt {
    return this.transaction(() => {
      const mutation = this.mutation(requestId)
      if (!mutation) {
        throw new Error('Unknown Knowledge publication request')
      }
      if (mutation.receipt.state === 'published') {
        return mutation.receipt
      }
      if (mutation.receipt.state === 'conflicted') {
        throw new Error('Conflicted Knowledge publication cannot be overwritten')
      }
      this.assertCheckpoint(mutation.plan.before)
      const receipt: KnowledgePublicationReceipt = { ...mutation.receipt, state: 'published' }
      this.db
        .prepare('UPDATE checkpoint SET manifest=? WHERE singleton=1')
        .run(manifestText(mutation.plan.after))
      const scope = scopeKey(mutation.plan.scope)
      for (const guard of mutation.plan.guards) {
        if (guard.state === 'restored') {
          this.db
            .prepare("DELETE FROM lifecycle_guards WHERE scope=? AND id=? AND state='superseded'")
            .run(scope, guard.id)
        } else {
          this.db
            .prepare(
              "INSERT INTO lifecycle_guards(scope,id,state) VALUES (?,?,?) ON CONFLICT(scope,id) DO UPDATE SET state=CASE WHEN lifecycle_guards.state='withdrawn' THEN 'withdrawn' ELSE excluded.state END"
            )
            .run(scope, guard.id, guard.state)
        }
      }
      this.db
        .prepare("UPDATE publications SET state='published',receipt=? WHERE request_id=?")
        .run(JSON.stringify(receipt), requestId)
      this.db
        .prepare(
          'INSERT INTO git_outbox(sequence,plan) SELECT sequence,plan FROM publications WHERE request_id=?'
        )
        .run(requestId)
      return receipt
    })
  }

  conflict(
    requestId: string,
    message: string,
    displaced?: { path: string; bytes: Buffer | null }
  ): KnowledgePublicationReceipt {
    return this.transaction(() => {
      const mutation = this.mutation(requestId)
      if (!mutation || mutation.receipt.state !== 'pending') {
        throw new Error('Only pending Knowledge publications can be marked conflicted')
      }
      const receipt: KnowledgePublicationReceipt = {
        ...mutation.receipt,
        state: 'conflicted',
        message
      }
      this.db
        .prepare("UPDATE publications SET state='conflicted',receipt=? WHERE request_id=?")
        .run(JSON.stringify(receipt), requestId)
      if (displaced) {
        this.db
          .prepare(
            'INSERT INTO publication_conflicts(request_id,path,displaced_base64) VALUES (?,?,?)'
          )
          .run(requestId, displaced.path, displaced.bytes?.toString('base64') ?? null)
      }
      return receipt
    })
  }

  displaced(requestId: string): { path: string; bytesBase64: string | null } | null {
    const row = this.db
      .prepare('SELECT path,displaced_base64 FROM publication_conflicts WHERE request_id=?')
      .get(requestId)
    return row
      ? {
          path: String(row.path),
          bytesBase64: row.displaced_base64 === null ? null : String(row.displaced_base64)
        }
      : null
  }

  guards(scope: KnowledgeScope): Map<string, 'withdrawn' | 'superseded'> {
    const guards = new Map<string, 'withdrawn' | 'superseded'>()
    for (const row of this.db
      .prepare('SELECT id,state FROM lifecycle_guards WHERE scope=?')
      .all(scopeKey(scope))) {
      if (typeof row.id !== 'string' || (row.state !== 'withdrawn' && row.state !== 'superseded')) {
        throw new Error('Invalid Knowledge lifecycle guard; recovery review required')
      }
      guards.set(row.id, row.state)
    }
    return guards
  }
}
