import { expect, it } from 'vitest'
import { knowledgeMutationSchema } from '../../../shared/knowledge/knowledge-mutation'
import { knowledgeLinkGraph } from './knowledge-markdown-links'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

it('resolves only authored scoped links, keeps ambiguity inert, and redirects merges without changing link bytes', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const garden = await fixture.page('Garden')
    const orchard = await fixture.page('Orchard', {}, ['Apple'])
    const hidden = await fixture.page('Hidden')
    await fixture.page('Decoy', {}, ['Duplicate'])
    await fixture.page('Twin', {}, ['Duplicate'])
    const body = [
      '[[Apple]] [Orchard](orchard.md)',
      '`[[Hidden]]`',
      '```md\n[[Hidden]]\n```',
      '<div>[[Hidden]]</div>',
      '![Hidden](hidden.md)',
      '\\[[Hidden]]',
      '<!-- backlinks:start -->\n[[Hidden]]\n<!-- backlinks:end -->',
      '[[Duplicate]] [[Nowhere]]',
      `[escape](../../${orchard.metadata.id}.md)`
    ].join('\n\n')
    await fixture.store.savePage(
      { ...fixture.fence(), ...fixture.target(garden), body },
      fixture.access
    )
    const catalog = await fixture.store.read(fixture.access)
    const graph = knowledgeLinkGraph(catalog, fixture.journal.guards(fixture.access.scope))
    expect(graph.neighbours.get(garden.metadata.id)?.size).toBe(1)
    expect(graph.neighbours.get(hidden.metadata.id)?.size).toBe(0)
    expect(graph.links.get(garden.metadata.id)?.map((link) => link.status)).toEqual([
      'resolved',
      'resolved',
      'ambiguous',
      'missing',
      'missing'
    ])
    expect(
      await fixture.store.query(
        {
          operation: 'connections',
          id: garden.metadata.id,
          direction: 'links',
          limit: 20,
          offset: 0
        },
        fixture.access
      )
    ).toMatchObject({ total: 1, records: [{ title: 'Orchard' }] })
    expect(
      await fixture.store.query(
        {
          operation: 'connections',
          id: orchard.metadata.id,
          direction: 'backlinks',
          limit: 20,
          offset: 0
        },
        fixture.access
      )
    ).toMatchObject({ total: 1, records: [{ title: 'Garden' }] })
    await expect(
      fixture.store.query(
        {
          operation: 'connections',
          id: garden.metadata.id,
          direction: 'links',
          limit: 20,
          offset: 0
        },
        {
          ...fixture.access,
          scope: { visibility: 'conversation', sessionId: '123e4567-e89b-42d3-a456-426614174000' }
        }
      )
    ).rejects.toThrow('unavailable in this partition')
    const survivor = await fixture.page('Survivor')
    await fixture.store.mutate(
      knowledgeMutationSchema.parse({
        ...fixture.fence(),
        operation: 'merge',
        absorbed: fixture.target(orchard),
        survivor: fixture.target(survivor),
        reason: 'Both projects are one.'
      }),
      fixture.access
    )
    expect(
      await fixture.store.query(
        {
          operation: 'connections',
          id: garden.metadata.id,
          direction: 'links',
          limit: 20,
          offset: 0
        },
        fixture.access
      )
    ).toMatchObject({ total: 1, records: [{ title: 'Survivor' }] })
    expect(
      (await fixture.store.read(fixture.access)).current.find(
        (record) => record.metadata.id === garden.metadata.id
      )?.body
    ).toBe(body)
  } finally {
    await fixture.close()
  }
})
