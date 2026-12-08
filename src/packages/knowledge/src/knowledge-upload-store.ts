import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { knowledgeUploadFilename } from './knowledge-upload-filename'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type SyncDatabase from '../../../main/sqlite/sync-database'
import type { KnowledgeScope } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgePublication } from '../../../shared/knowledge/knowledge-publication'
import {
  KNOWLEDGE_UPLOAD_CHUNK_BYTES,
  knowledgeBlobReferenceSchema,
  knowledgeUploadSchema,
  type KnowledgeBlobReference,
  type KnowledgeUpload
} from '../../../shared/knowledge/knowledge-attachment'

const rowSchema = lazyZodSchema(() =>
  z.object({
    request_id: z.uuid(),
    actor: z.string(),
    scope: z.string(),
    metadata: z.string(),
    path: z.string(),
    size: z.number().int().nonnegative(),
    sha256: z.string().nullable(),
    final_offset: z.number().nullable(),
    stage: z.string().nullable()
  })
)
export type KnowledgeUploadRow = z.infer<typeof rowSchema>
export type KnowledgeUploadStage = { path: string; dev: string; ino: string }
const scopeKey = (scope: KnowledgeScope) =>
  scope.visibility === 'private' ? 'private' : `conversations/${scope.sessionId}`

export class KnowledgeUploadStore {
  constructor(private readonly db: SyncDatabase) {}

  row(id: string): KnowledgeUploadRow {
    const row = this.db
      .prepare(
        'SELECT request_id,actor,scope,metadata,path,size,sha256,final_offset,stage FROM knowledge_uploads WHERE request_id=?'
      )
      .get(id)
    if (!row) {
      throw new Error('Knowledge upload is unavailable')
    }
    return rowSchema.parse(row)
  }

  append(
    value: KnowledgeUpload,
    actor: string,
    scope: KnowledgeScope,
    assertCurrent: () => void
  ): KnowledgeUploadRow {
    const input = knowledgeUploadSchema.parse(value)
    const bytes = Buffer.from(input.bytesBase64, 'base64')
    if (
      bytes.length > KNOWLEDGE_UPLOAD_CHUNK_BYTES ||
      bytes.toString('base64') !== input.bytesBase64 ||
      (!input.final && !bytes.length)
    ) {
      throw new Error(
        'Knowledge upload requires canonical base64 chunks of 1–48 KiB (empty only for final)'
      )
    }
    const { offset: _offset, bytesBase64: _data, final: _final, ...identity } = input
    const metadata = JSON.stringify(identity)
    const partition = scopeKey(scope)
    assertCurrent()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.db
        .prepare('SELECT request_id FROM knowledge_uploads WHERE request_id=?')
        .get(input.requestId)
      if (!existing) {
        if (input.offset !== 0) {
          throw new Error('Knowledge upload must begin at offset zero')
        }
        const safe = knowledgeUploadFilename(input.filename)
        this.db
          .prepare(
            'INSERT INTO knowledge_uploads(request_id,actor,scope,metadata,path) VALUES (?,?,?,?,?)'
          )
          .run(
            input.requestId,
            actor,
            partition,
            metadata,
            `${partition}/artifacts/${input.requestId}/${safe}`
          )
      }
      const row = this.row(input.requestId)
      if (row.actor !== actor || row.scope !== partition || row.metadata !== metadata) {
        throw new Error('Knowledge upload request ID was reused with different input or authority')
      }
      const previous = this.db
        .prepare('SELECT bytes,final FROM knowledge_upload_chunks WHERE request_id=? AND offset=?')
        .get(input.requestId, input.offset)
      if (previous) {
        if (
          !(previous.bytes instanceof Uint8Array) ||
          !bytes.equals(previous.bytes) ||
          previous.final !== Number(input.final)
        ) {
          throw new Error('Knowledge upload chunk replay differs from its retained bytes')
        }
      } else {
        if (
          row.final_offset !== null ||
          input.offset !== row.size ||
          !Number.isSafeInteger(input.offset + bytes.length)
        ) {
          throw new Error(
            'Knowledge upload requires the next contiguous offset before finalization'
          )
        }
        this.db
          .prepare('INSERT INTO knowledge_upload_chunks VALUES (?,?,?,?)')
          .run(input.requestId, input.offset, bytes, Number(input.final))
        this.db
          .prepare('UPDATE knowledge_uploads SET size=?,final_offset=? WHERE request_id=?')
          .run(row.size + bytes.length, input.final ? input.offset : null, input.requestId)
      }
      assertCurrent()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.row(input.requestId)
  }

  *chunks(id: string): Generator<Buffer> {
    const row = this.row(id)
    let offset = 0
    while (offset < row.size) {
      const chunk = this.db
        .prepare('SELECT bytes FROM knowledge_upload_chunks WHERE request_id=? AND offset=?')
        .get(id, offset)?.bytes
      if (
        !(chunk instanceof Uint8Array) ||
        !chunk.length ||
        chunk.length > KNOWLEDGE_UPLOAD_CHUNK_BYTES ||
        offset + chunk.length > row.size
      ) {
        throw new Error('Knowledge upload journal has incomplete or invalid retained chunks')
      }
      offset += chunk.length
      yield Buffer.from(chunk)
    }
  }

  finalize(id: string, assertCurrent: () => void): KnowledgeBlobReference {
    const row = this.row(id)
    if (row.final_offset === null) {
      throw new Error('Knowledge upload has not received its final chunk')
    }
    const hash = createHash('sha256')
    for (const bytes of this.chunks(id)) {
      assertCurrent()
      hash.update(bytes)
    }
    const sha256 = hash.digest('hex')
    const identity = knowledgeUploadSchema
      .omit({ offset: true, bytesBase64: true, final: true })
      .parse(JSON.parse(row.metadata))
    if (identity.expectedSha256 && identity.expectedSha256 !== sha256) {
      throw new Error('Knowledge upload does not match the observed source SHA-256')
    }
    if (row.sha256 && row.sha256 !== sha256) {
      throw new Error('Knowledge upload retained bytes changed after finalization')
    }
    assertCurrent()
    this.db.prepare('UPDATE knowledge_uploads SET sha256=? WHERE request_id=?').run(sha256, id)
    return knowledgeBlobReferenceSchema.parse({ uploadId: id, sha256, size: row.size })
  }

  assertReference(ref: KnowledgeBlobReference, path: string): KnowledgeUploadRow {
    const row = this.row(ref.uploadId)
    if (
      row.final_offset === null ||
      row.sha256 !== ref.sha256 ||
      row.size !== ref.size ||
      row.path !== path
    ) {
      throw new Error('Knowledge publication upload identity is unavailable or changed')
    }
    const final = this.db
      .prepare('SELECT bytes,final FROM knowledge_upload_chunks WHERE request_id=? AND offset=?')
      .get(ref.uploadId, row.final_offset)
    if (
      !(final?.bytes instanceof Uint8Array) ||
      final.final !== 1 ||
      row.final_offset + final.bytes.length !== row.size
    ) {
      throw new Error('Knowledge upload final chunk is unavailable')
    }
    return row
  }

  assertPublication(plan: KnowledgePublication): void {
    for (const change of plan.changes) {
      if (change.blob) {
        const row = this.assertReference(change.blob, change.path)
        if (row.actor !== plan.agentId || row.scope !== scopeKey(plan.scope)) {
          throw new Error('Knowledge upload does not belong to this publication authority')
        }
      }
    }
  }

  stage(id: string, value: KnowledgeUploadStage | null): void {
    this.db
      .prepare('UPDATE knowledge_uploads SET stage=? WHERE request_id=?')
      .run(value ? JSON.stringify(value) : null, id)
  }

  bytes(ref: KnowledgeBlobReference, assertCurrent: () => void = () => {}): Buffer {
    if (ref.size >= 100 * 1024 * 1024) {
      throw new Error('Large Knowledge originals are excluded from Git snapshots')
    }
    const row = this.row(ref.uploadId)
    this.assertReference(ref, row.path)
    const chunks: Buffer[] = []
    for (const chunk of this.chunks(ref.uploadId)) {
      assertCurrent()
      chunks.push(chunk)
    }
    const bytes = Buffer.concat(chunks, ref.size)
    if (createHash('sha256').update(bytes).digest('hex') !== ref.sha256) {
      throw new Error('Knowledge upload snapshot hash mismatch')
    }
    return bytes
  }
}
