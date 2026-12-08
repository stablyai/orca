import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import SyncDatabase from '../../../main/sqlite/sync-database'
import { KnowledgePublicationJournal } from './knowledge-publication-journal'
import type { KnowledgePublication } from '../../../shared/knowledge/knowledge-publication'

it('upgrades a legacy journal without changing its pending publication and refuses missing durable upload tables after upgrade', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-knowledge-upload-schema-'))
  const path = join(directory, 'state.sqlite')
  let db = new SyncDatabase(path)
  try {
    const manifest = {
      format: 'knowledge-vault-v2' as const,
      vaultId: '123e4567-e89b-42d3-a456-426614174000',
      generation: 0,
      publicationId: '123e4567-e89b-42d3-a456-426614174001'
    }
    const journal = KnowledgePublicationJournal.initialize(db, manifest)
    const plan: KnowledgePublication = {
      requestId: '123e4567-e89b-42d3-a456-426614174002',
      operation: 'save_page',
      payloadHash: '0'.repeat(64),
      agentId: 'fixture-bot',
      scope: { visibility: 'private' },
      before: manifest,
      after: { ...manifest, generation: 1, publicationId: '123e4567-e89b-42d3-a456-426614174003' },
      changes: [
        {
          path: 'private/projects/fixture.md',
          beforeHash: null,
          beforeBytesBase64: null,
          bytesBase64: Buffer.from('retained proposed bytes').toString('base64')
        }
      ],
      guards: []
    }
    const accepted = journal.accept(plan, '2026-01-01T00:00:00Z')
    db.exec(
      'DROP TABLE knowledge_upload_chunks; DROP TABLE knowledge_uploads; UPDATE knowledge_schema SET version=1;'
    )
    db.close()
    db = new SyncDatabase(path, { fileMustExist: true })
    const upgraded = new KnowledgePublicationJournal(db)
    expect(db.prepare('SELECT version FROM knowledge_schema').get()?.version).toBe(2)
    expect(upgraded.mutation(plan.requestId)).toEqual({ plan, receipt: accepted })
    expect(() => upgraded.assertCheckpoint(manifest)).not.toThrow()
    db.exec('DROP TABLE knowledge_upload_chunks')
    expect(() => new KnowledgePublicationJournal(db)).toThrow('knowledge_upload_chunks')
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE name='knowledge_upload_chunks'").get()
    ).toBeUndefined()
  } finally {
    db.close()
    await rm(directory, { recursive: true, force: true })
  }
})
