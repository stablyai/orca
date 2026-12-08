import { readFile, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  knowledgeManifestSchema,
  type KnowledgePublication
} from '../../../shared/knowledge/knowledge-publication'
import { knowledgeRecoverySchema } from '../../../shared/knowledge/knowledge-recovery'
import { encodeKnowledgeRecord, knowledgeDigest } from './knowledge-record-codec'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

it('recovers scoped accepted writes after restart and retains conflicts without exposing a partial catalog', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const page = await fixture.page('Community garden')
    const before = knowledgeManifestSchema.parse(
      JSON.parse(await readFile(join(fixture.folder, 'vault.json'), 'utf8'))
    )
    const after = { ...before, generation: before.generation + 1, publicationId: randomUUID() }
    const raw = encodeKnowledgeRecord({ ...page.metadata, revision: 2 }, 'Recovered page.')
    const manifestBytes = await readFile(join(fixture.folder, 'vault.json'))
    const plan: KnowledgePublication = {
      requestId: randomUUID(),
      operation: 'save_page',
      payloadHash: 'a'.repeat(64),
      agentId: 'garden-bot',
      scope: fixture.access.scope,
      before,
      after,
      items: [
        {
          id: page.metadata.id,
          revision: 2,
          hash: knowledgeDigest(raw),
          ontologyFingerprint: fixture.fence().expectedOntologyFingerprint
        }
      ],
      changes: [
        {
          path: `private/${page.path}`,
          beforeHash: page.hash,
          beforeBytesBase64: Buffer.from(page.raw).toString('base64'),
          bytesBase64: Buffer.from(raw).toString('base64')
        },
        {
          path: 'vault.json',
          beforeHash: knowledgeDigest(manifestBytes),
          beforeBytesBase64: manifestBytes.toString('base64'),
          bytesBase64: Buffer.from(JSON.stringify(after)).toString('base64')
        }
      ],
      guards: []
    }
    fixture.journal.accept(plan, '2026-12-06T12:00:00Z')
    await fixture.reopen()
    await expect(fixture.store.authorize(fixture.access)).resolves.toBeUndefined()
    await expect(fixture.store.read(fixture.access)).rejects.toThrow('no partial catalog')
    const first = await fixture.store.recover(
      knowledgeRecoverySchema.parse({
        operation: 'mutation',
        requestId: plan.requestId,
        recordId: page.metadata.id,
        view: 'proposed',
        maxBytes: 16
      }),
      fixture.access
    )
    expect(first).toMatchObject({
      bytesBase64: Buffer.from(raw).subarray(0, 16).toString('base64'),
      offset: 0,
      nextOffset: 16,
      hash: knowledgeDigest(raw)
    })
    await expect(
      fixture.store.recover(
        knowledgeRecoverySchema.parse({
          operation: 'mutation',
          requestId: plan.requestId,
          recordId: page.metadata.id,
          view: 'proposed',
          offset: 16
        }),
        fixture.access
      )
    ).rejects.toThrow('paging lacks its observed hash')
    await expect(
      fixture.store.recover(
        knowledgeRecoverySchema.parse({
          operation: 'resume',
          requestId: plan.requestId,
          expectedVaultId: before.vaultId
        }),
        { ...fixture.access, writesEnabled: false }
      )
    ).rejects.toThrow('writes are disabled')
    const resumed = await fixture.store.recover(
      { operation: 'resume', requestId: plan.requestId, expectedVaultId: before.vaultId },
      fixture.access
    )
    expect(resumed).toMatchObject({ state: 'published', at: '2026-12-06T12:00:00Z' })
    const current = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === page.metadata.id
    )!
    expect(current.body).toBe('Recovered page.')
    expect(current.metadata.revision).toBe(2)
    expect(
      await fixture.store.recover(
        knowledgeRecoverySchema.parse({ operation: 'history', id: page.metadata.id, limit: 1 }),
        fixture.access
      )
    ).toMatchObject({
      snapshotSequence: 2,
      nextBeforeSequence: 2,
      receipts: [{ requestId: plan.requestId }]
    })
    expect(
      await fixture.store.recover(
        knowledgeRecoverySchema.parse({
          operation: 'history',
          id: page.metadata.id,
          limit: 1,
          snapshotSequence: 2,
          beforeSequence: 2
        }),
        fixture.access
      )
    ).toMatchObject({
      nextBeforeSequence: null,
      receipts: [{ operation: 'save_page', state: 'published' }]
    })
    const conflictAfter = {
      ...after,
      generation: after.generation + 1,
      publicationId: randomUUID()
    }
    const conflictRaw = encodeKnowledgeRecord(
      { ...current.metadata, revision: 3 },
      'Unpublished replacement.'
    )
    const conflict: KnowledgePublication = {
      ...plan,
      requestId: randomUUID(),
      before: after,
      after: conflictAfter,
      items: [{ ...plan.items![0]!, revision: 3, hash: knowledgeDigest(conflictRaw) }],
      changes: [
        {
          ...plan.changes[0]!,
          beforeHash: current.hash,
          beforeBytesBase64: Buffer.from(current.raw).toString('base64'),
          bytesBase64: Buffer.from(conflictRaw).toString('base64')
        },
        {
          ...plan.changes[1]!,
          beforeHash: knowledgeDigest(JSON.stringify(after)),
          beforeBytesBase64: Buffer.from(JSON.stringify(after)).toString('base64'),
          bytesBase64: Buffer.from(JSON.stringify(conflictAfter)).toString('base64')
        }
      ]
    }
    fixture.journal.accept(conflict, '2026-12-06T13:00:00Z')
    await writeFile(
      join(fixture.folder, 'private', page.path),
      'External bytes that must not be overwritten.'
    )
    expect(
      await fixture.store.recover(
        { operation: 'resume', requestId: conflict.requestId, expectedVaultId: before.vaultId },
        fixture.access
      )
    ).toMatchObject({ state: 'conflicted' })
    expect(
      await fixture.store.recover(
        knowledgeRecoverySchema.parse({
          operation: 'mutation',
          requestId: conflict.requestId,
          view: 'displaced'
        }),
        fixture.access
      )
    ).toMatchObject({
      bytesBase64: Buffer.from('External bytes that must not be overwritten.').toString('base64')
    })
    expect(await readFile(join(fixture.folder, 'private', page.path), 'utf8')).toBe(
      'External bytes that must not be overwritten.'
    )
    await expect(fixture.store.read(fixture.access)).rejects.toThrow('no partial catalog')
  } finally {
    await fixture.close()
  }
})
