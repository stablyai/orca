import { randomUUID } from 'node:crypto'
import { readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { knowledgeMutationSchema } from '../../../shared/knowledge/knowledge-mutation'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

it('persists source-unit receipts, skips unchanged ingestion and fences competing changes', async () => {
  const fixture = await knowledgeLifecycleFixture()
  const source = { provider: 'fixture', key: 'book/chapter-1', sha256: 'a'.repeat(64) }
  const check = () => fixture.store.query({ operation: 'source_check', source }, fixture.access)
  const batch = () =>
    knowledgeMutationSchema.parse({
      ...fixture.fence(),
      operation: 'publish_batch',
      source: { ...source },
      items: [
        {
          key: 'guide',
          kind: 'page',
          input: { title: 'Source guide', type: 'project', body: 'Original explanation.' }
        }
      ]
    })
  try {
    expect(await check()).toEqual({ state: 'missing', receipt: null })
    const first = batch()
    const initial = await fixture.store.mutate(first, fixture.access)
    expect(initial).toMatchObject({ state: 'published', source, git: { state: 'committed' } })
    expect(await check()).toEqual({ state: 'unchanged', receipt: initial })
    const manifest = await readFile(join(fixture.folder, 'vault.json'), 'utf8')
    const skipped = batch()
    expect(await fixture.store.mutate(skipped, fixture.access)).toEqual(initial)
    expect(fixture.journal.mutation(skipped.requestId)).toBeNull()
    expect(await readFile(join(fixture.folder, 'vault.json'), 'utf8')).toBe(manifest)
    await fixture.reopen()
    expect(await check()).toEqual({ state: 'unchanged', receipt: initial })
    expect(await fixture.store.mutate(batch(), fixture.access)).toEqual(initial)
    source.sha256 = 'b'.repeat(64)
    expect(await check()).toEqual({ state: 'changed', receipt: initial })
    await expect(fixture.store.mutate(batch(), fixture.access)).rejects.toThrow(
      'expectedPreviousRequestId'
    )
    const stale = { ...batch(), expectedPreviousRequestId: randomUUID() }
    await expect(fixture.store.mutate(stale, fixture.access)).rejects.toThrow(
      'expectedPreviousRequestId'
    )
    expect(await readFile(join(fixture.folder, 'vault.json'), 'utf8')).toBe(manifest)
    const guide = initial.items![0]!
    const update = {
      ...batch(),
      expectedPreviousRequestId: initial.requestId,
      items: [
        {
          key: 'guide',
          kind: 'page',
          input: {
            id: guide.id,
            expectedRevision: 1,
            expectedHash: guide.hash,
            body: 'Revised explanation.'
          }
        }
      ]
    }
    const competing = {
      ...update,
      requestId: randomUUID(),
      source: { ...source, sha256: 'c'.repeat(64) }
    }
    const results = await Promise.allSettled([
      fixture.store.mutate(knowledgeMutationSchema.parse(update), fixture.access),
      fixture.store.mutate(knowledgeMutationSchema.parse(competing), fixture.access)
    ])
    expect(results[0].status).toBe('fulfilled')
    expect(results[1].status).toBe('rejected')
    const latest = fixture.journal.mutation(update.requestId)!.receipt
    expect(latest).toMatchObject({
      state: 'published',
      source,
      items: [{ id: guide.id, revision: 2 }]
    })
    expect(await check()).toEqual({ state: 'unchanged', receipt: latest })
    const latestPlan = fixture.journal.mutation(update.requestId)!.plan
    const rejectedId = randomUUID()
    expect(() =>
      fixture.journal.accept(
        {
          ...latestPlan,
          requestId: rejectedId,
          source: { ...source, sha256: 'd'.repeat(64) },
          expectedPreviousRequestId: initial.requestId,
          before: latestPlan.after,
          after: {
            ...latestPlan.after,
            generation: latestPlan.after.generation + 1,
            publicationId: randomUUID()
          }
        },
        '2026-12-07T12:00:00.000Z'
      )
    ).toThrow('expectedPreviousRequestId')
    expect(fixture.journal.mutation(rejectedId)).toBeNull()
    await fixture.reopen()
    expect(await check()).toEqual({ state: 'unchanged', receipt: latest })
    expect(await fixture.store.mutate(first, fixture.access)).toEqual(initial)
    expect(await check()).toEqual({ state: 'unchanged', receipt: latest })
    const records = (await fixture.store.read(fixture.access)).current
    expect(records).toHaveLength(1)
    expect(records[0]!.body).toBe('Revised explanation.')
  } finally {
    await fixture.close()
  }
})

it('keeps source receipts partitioned and requires current storage identity and write authority', async () => {
  const fixture = await knowledgeLifecycleFixture()
  const source = { provider: 'fixture', key: "book' OR 1=1 --", sha256: 'a'.repeat(64) }
  const batch = () =>
    knowledgeMutationSchema.parse({
      ...fixture.fence(),
      operation: 'publish_batch',
      source,
      items: [
        {
          key: 'guide',
          kind: 'page',
          input: { title: 'Private source', type: 'project', body: 'Scoped explanation.' }
        }
      ]
    })
  try {
    const privateReceipt = await fixture.store.mutate(batch(), fixture.access)
    const conversation = {
      ...fixture.access,
      scope: {
        visibility: 'conversation' as const,
        sessionId: '10000000-0000-4000-8000-000000000001'
      }
    }
    expect(await fixture.store.query({ operation: 'source_check', source }, conversation)).toEqual({
      state: 'missing',
      receipt: null
    })
    const ownReceipt = await fixture.store.mutate(batch(), conversation)
    expect(ownReceipt.requestId).not.toBe(privateReceipt.requestId)
    expect(await fixture.store.query({ operation: 'source_check', source }, conversation)).toEqual({
      state: 'unchanged',
      receipt: ownReceipt
    })
    expect(
      await fixture.store.query(
        { operation: 'source_check', source: { ...source, provider: 'other' } },
        fixture.access
      )
    ).toEqual({ state: 'missing', receipt: null })
    expect(
      await fixture.store.query(
        { operation: 'source_check', source: { ...source, key: 'other' } },
        fixture.access
      )
    ).toEqual({ state: 'missing', receipt: null })
    await expect(
      fixture.store.mutate({ ...batch(), expectedVaultId: randomUUID() }, fixture.access)
    ).rejects.toThrow('different configured vault')
    await expect(
      fixture.store.mutate(batch(), { ...fixture.access, writesEnabled: false })
    ).rejects.toThrow('writes are disabled')
    await fixture.reopen()
    await rename(join(fixture.folder, 'private'), join(fixture.folder, 'displaced-private'))
    await expect(
      fixture.store.query({ operation: 'source_check', source }, fixture.access)
    ).rejects.toThrow('partition disappeared')
    await expect(fixture.store.mutate(batch(), fixture.access)).rejects.toThrow(
      'partition disappeared'
    )
  } finally {
    await fixture.close()
  }
})
