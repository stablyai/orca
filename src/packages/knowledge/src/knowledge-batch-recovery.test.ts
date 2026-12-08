import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { knowledgeMutationSchema } from '../../../shared/knowledge/knowledge-mutation'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

it('withholds an interrupted multi-file batch until restart and replay finish its original intent', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const first = join(fixture.folder, 'private', 'projects', 'first-batch-page.md')
    const second = join(fixture.folder, 'private', 'projects', 'second-batch-page.md')
    const manifest = await readFile(join(fixture.folder, 'vault.json'), 'utf8')
    const input = knowledgeMutationSchema.parse({
      ...fixture.fence(),
      operation: 'publish_batch',
      source: { provider: 'fixture', key: 'interrupted-chapter', sha256: 'a'.repeat(64) },
      items: [
        {
          key: 'first',
          kind: 'page',
          input: {
            title: 'First batch page',
            type: 'project',
            body: 'First half of one publication.'
          }
        },
        {
          key: 'second',
          kind: 'page',
          input: { title: 'Second batch page', type: 'project', body: '[[@first|First page]]' }
        }
      ]
    })
    await expect(
      fixture.store.mutate(input, {
        ...fixture.access,
        assertCurrent: () => {
          if (existsSync(first)) {
            throw new Error('Fixture authority revoked after first install')
          }
        }
      })
    ).rejects.toThrow('authority revoked after first install')
    expect(existsSync(first)).toBe(true)
    expect(existsSync(second)).toBe(false)
    expect(await readFile(join(fixture.folder, 'vault.json'), 'utf8')).toBe(manifest)
    const pending = fixture.journal.mutation(input.requestId)!
    expect(pending.receipt.state).toBe('pending')
    expect(pending.receipt.source).toEqual(
      input.operation === 'publish_batch' ? input.source : null
    )
    expect(pending.plan.changes).toHaveLength(3)
    await expect(fixture.store.read(fixture.access)).rejects.toThrow('no partial catalog returned')
    await fixture.reopen()
    await expect(
      fixture.store.query(
        {
          operation: 'source_check',
          source: { provider: 'fixture', key: 'interrupted-chapter', sha256: 'a'.repeat(64) }
        },
        fixture.access
      )
    ).rejects.toThrow('no partial catalog returned')
    await expect(fixture.store.read(fixture.access)).rejects.toThrow('no partial catalog returned')
    const receipt = await fixture.store.mutate(input, fixture.access)
    expect(receipt).toMatchObject({ state: 'published', git: { state: 'committed' } })
    expect(receipt.items).toEqual(pending.plan.items)
    expect(
      await fixture.store.query(
        {
          operation: 'source_check',
          source: { provider: 'fixture', key: 'interrupted-chapter', sha256: 'a'.repeat(64) }
        },
        fixture.access
      )
    ).toEqual({ state: 'unchanged', receipt })
    const catalog = await fixture.store.read(fixture.access)
    expect(catalog.current.map((record) => record.metadata.title).sort()).toEqual([
      'First batch page',
      'Second batch page'
    ])
    expect(catalog.diagnostics).toEqual([])
    expect(existsSync(second)).toBe(true)
    expect(await fixture.store.mutate(input, fixture.access)).toEqual(receipt)
  } finally {
    await fixture.close()
  }
})
