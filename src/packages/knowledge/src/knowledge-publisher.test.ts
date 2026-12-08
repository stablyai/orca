import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import SyncDatabase from '../../../main/sqlite/sync-database'
import { KnowledgePublicationJournal } from './knowledge-publication-journal'
import { KnowledgePublisher } from './knowledge-publisher'
import type {
  KnowledgeManifest,
  KnowledgePublication
} from '../../../shared/knowledge/knowledge-publication'

it('resumes accepted file publications after restart and retains conflicting bytes without partial reads', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-knowledge-publisher-'))
  let db: SyncDatabase | undefined
  try {
    const root = join(directory, 'vault')
    await mkdir(root)
    const before: KnowledgeManifest = {
      format: 'knowledge-vault-v2',
      vaultId: '123e4567-e89b-42d3-a456-426614174000',
      generation: 0,
      publicationId: '123e4567-e89b-42d3-a456-426614174001'
    }
    const after: KnowledgeManifest = {
      ...before,
      generation: 1,
      publicationId: '123e4567-e89b-42d3-a456-426614174002'
    }
    const manifestBytes = JSON.stringify(before)
    await writeFile(join(root, 'vault.json'), manifestBytes)
    db = new SyncDatabase(join(directory, 'state.sqlite'))
    let journal = KnowledgePublicationJournal.initialize(db, before)
    const plan: KnowledgePublication = {
      requestId: '123e4567-e89b-42d3-a456-426614174003',
      operation: 'save_page',
      payloadHash: 'a'.repeat(64),
      agentId: 'garden-bot',
      scope: { visibility: 'private' },
      before,
      after,
      changes: [
        {
          path: 'private/projects/garden.md',
          beforeHash: null,
          beforeBytesBase64: null,
          bytesBase64: Buffer.from('First saved page').toString('base64')
        },
        {
          path: 'vault.json',
          beforeHash: createHash('sha256').update(manifestBytes).digest('hex'),
          beforeBytesBase64: Buffer.from(manifestBytes).toString('base64'),
          bytesBase64: Buffer.from(JSON.stringify(after)).toString('base64')
        }
      ],
      guards: []
    }
    journal.accept(plan, '2026-12-06T12:00:00Z')
    db.close()
    db = new SyncDatabase(join(directory, 'state.sqlite'), { fileMustExist: true })
    journal = new KnowledgePublicationJournal(db)
    const publisher = new KnowledgePublisher(root, journal)
    expect(
      (await publisher.resume(plan.requestId, { visibility: 'private' }, () => {})).state
    ).toBe('published')
    expect(await readFile(join(root, 'private', 'projects', 'garden.md'), 'utf8')).toBe(
      'First saved page'
    )
    const next: KnowledgePublication = {
      ...plan,
      requestId: '123e4567-e89b-42d3-a456-426614174004',
      before: after,
      after: { ...after, generation: 2, publicationId: '123e4567-e89b-42d3-a456-426614174005' },
      changes: [
        {
          path: 'private/projects/garden.md',
          beforeHash: createHash('sha256').update('First saved page').digest('hex'),
          beforeBytesBase64: Buffer.from('First saved page').toString('base64'),
          bytesBase64: Buffer.from('Bot replacement').toString('base64')
        }
      ],
      guards: [{ id: 'garden', state: 'withdrawn' }]
    }
    journal.accept(next, '2026-12-06T13:00:00Z')
    await writeFile(join(root, 'private', 'projects', 'garden.md'), 'External correction')
    expect(
      (await publisher.resume(next.requestId, { visibility: 'private' }, () => {})).state
    ).toBe('conflicted')
    expect(await readFile(join(root, 'private', 'projects', 'garden.md'), 'utf8')).toBe(
      'External correction'
    )
    expect(journal.displaced(next.requestId)).toEqual({
      path: 'private/projects/garden.md',
      bytesBase64: 'RXh0ZXJuYWwgY29ycmVjdGlvbg=='
    })
    expect([...journal.guards({ visibility: 'private' })]).toEqual([])
    expect(() => journal.assertReadable()).toThrow('no partial catalog returned')
    await expect(
      publisher.resume(next.requestId, { visibility: 'private' }, () => {})
    ).rejects.toThrow('cannot be overwritten')
  } finally {
    db?.close()
    await rm(directory, { recursive: true, force: true })
  }
})
