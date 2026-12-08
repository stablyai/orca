import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import SyncDatabase from '../../../main/sqlite/sync-database'
import { KnowledgePublicationJournal } from './knowledge-publication-journal'
import type { KnowledgePublication } from '../../../shared/knowledge/knowledge-publication'

it('retains pending intent across restart and publishes withdrawal guards atomically', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-knowledge-journal-'))
  let db: SyncDatabase | undefined
  try {
    const path = join(directory, 'state.sqlite')
    db = new SyncDatabase(path)
    const plan: KnowledgePublication = {
      requestId: '123e4567-e89b-42d3-a456-426614174000',
      operation: 'withdraw',
      payloadHash: 'a'.repeat(64),
      agentId: 'bot-garden',
      scope: { visibility: 'private' },
      before: {
        format: 'knowledge-vault-v2',
        vaultId: '123e4567-e89b-42d3-a456-426614174001',
        generation: 0,
        publicationId: '123e4567-e89b-42d3-a456-426614174002'
      },
      after: {
        format: 'knowledge-vault-v2',
        vaultId: '123e4567-e89b-42d3-a456-426614174001',
        generation: 1,
        publicationId: '123e4567-e89b-42d3-a456-426614174003'
      },
      changes: [
        {
          path: 'private/projects/garden.md',
          beforeHash: createHash('sha256').update('retained original bytes').digest('hex'),
          bytesBase64: Buffer.from('retained proposed bytes').toString('base64'),
          beforeBytesBase64: Buffer.from('retained original bytes').toString('base64')
        }
      ],
      guards: [{ id: 'garden', state: 'withdrawn' }]
    }
    let journal = KnowledgePublicationJournal.initialize(db, plan.before)
    expect(journal.accept(plan, '2026-12-06T12:00:00Z').state).toBe('pending')
    db.close()
    db = new SyncDatabase(path, { fileMustExist: true })
    journal = new KnowledgePublicationJournal(db)
    expect(() => journal.assertReadable()).toThrow('no partial catalog returned')
    expect(journal.mutation(plan.requestId)?.plan.changes[0]?.bytesBase64).toBe(
      'cmV0YWluZWQgcHJvcG9zZWQgYnl0ZXM='
    )
    expect(journal.mutation(plan.requestId)?.plan.changes[0]?.beforeBytesBase64).toBe(
      'cmV0YWluZWQgb3JpZ2luYWwgYnl0ZXM='
    )
    expect(journal.accept(plan, '2026-12-06T13:00:00Z').at).toBe('2026-12-06T12:00:00Z')
    expect(() =>
      journal.accept({ ...plan, payloadHash: 'c'.repeat(64) }, '2026-12-06T13:00:00Z')
    ).toThrow('different publication')
    expect(journal.acknowledge(plan.requestId).state).toBe('published')
    expect([...journal.guards({ visibility: 'private' })]).toEqual([['garden', 'withdrawn']])
    expect([
      ...journal.guards({
        visibility: 'conversation',
        sessionId: '123e4567-e89b-42d3-a456-426614174004'
      })
    ]).toEqual([])
    expect(() => journal.assertCheckpoint(plan.before)).toThrow('checkpoint mismatch')
    expect(() => journal.assertReadable()).not.toThrow()
    expect(db.prepare('SELECT state FROM git_outbox').all()).toEqual([{ state: 'pending' }])
  } finally {
    db?.close()
    await rm(directory, { recursive: true, force: true })
  }
})
