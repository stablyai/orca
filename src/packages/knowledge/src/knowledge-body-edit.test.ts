import { expect, it } from 'vitest'
import { knowledgeMutationSchema } from '../../../shared/knowledge/knowledge-mutation'
import { knowledgeRecoverySchema } from '../../../shared/knowledge/knowledge-recovery'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

it('journals exact Unicode-safe edits without rebasing stale ranges or replacing unrelated metadata', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const page = await fixture.page('Garden 🌱', { status: 'paused' }, ['Planting'])
    const input = knowledgeMutationSchema.parse({
      ...fixture.fence(),
      operation: 'edit_body',
      ...fixture.target(page),
      start: 9,
      end: 18,
      replacement: 'Orchard 🍎'
    })
    if (input.operation !== 'edit_body') {
      throw new Error('Expected a body edit')
    }
    await expect(fixture.store.mutate({ ...input, start: 17 }, fixture.access)).rejects.toThrow(
      'complete Unicode characters'
    )
    await expect(
      fixture.store.mutate({ ...input, replacement: '\uD800' }, fixture.access)
    ).rejects.toThrow('complete Unicode characters')
    const receipt = await fixture.store.mutate(input, fixture.access)
    expect(await fixture.store.mutate(input, fixture.access)).toEqual(receipt)
    const changed = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === page.metadata.id
    )!
    expect(changed.body).toBe('## State\nOrchard 🍎 state.')
    expect(changed.metadata).toMatchObject({
      revision: 2,
      fields: { status: 'paused' },
      aliases: ['Planting']
    })
    await expect(
      fixture.store.mutate({ ...input, ...fixture.fence() }, fixture.access)
    ).rejects.toThrow('unavailable or changed')
    expect(
      await fixture.store.recover(
        knowledgeRecoverySchema.parse({
          operation: 'mutation',
          requestId: input.requestId,
          recordId: page.metadata.id,
          view: 'before'
        }),
        fixture.access
      )
    ).toMatchObject({ bytesBase64: Buffer.from(page.raw).toString('base64'), nextOffset: null })
  } finally {
    await fixture.close()
  }
})
