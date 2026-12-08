import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { KnowledgeQuery } from '../../../shared/knowledge/knowledge-query'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

it('verifies only matching scoped records with intact evidence and authored links', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const audit = await fixture.page('Replay audit')
    const generated = await fixture.page('Generated backlink only')
    const original = await fixture.page('Replay cutover guide', { occurred_at: '2026-12-07' })
    await fixture.store.savePage(
      {
        ...fixture.fence(),
        ...fixture.target(original),
        dependencies: [audit.metadata.id],
        body: `Use the [audit](replay-audit.md).\n\n<!-- backlinks:start -->\n[Generated](generated-backlink-only.md)\n<!-- backlinks:end -->\n`
      },
      fixture.access
    )
    const guide = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === original.metadata.id
    )!
    const claim = await fixture.remember(
      guide,
      'Keep the live test until replay selection is proven.'
    )
    const records: Extract<KnowledgeQuery, { operation: 'verify' }>['records'] = [
      {
        ...fixture.target(guide),
        owner: null,
        due_at: null,
        occurred_at: '2026-12-07',
        expectedDependencies: [audit.metadata.id],
        expectedLinks: [{ id: audit.metadata.id, href: 'replay-audit.md' }]
      },
      { ...fixture.target(claim), expectedEntities: [guide.metadata.id] }
    ]
    const query: Extract<KnowledgeQuery, { operation: 'verify' }> = {
      operation: 'verify',
      records,
      limit: 20,
      offset: 0
    }
    expect(await fixture.store.query(query, fixture.access)).toMatchObject({
      checked: 2,
      passed: 2,
      failed: 0,
      problems: [],
      totalProblems: 0,
      nextOffset: null,
      index: 'ready'
    })
    expect(
      await fixture.store.query(query, {
        ...fixture.access,
        scope: { visibility: 'conversation', sessionId: '123e4567-e89b-42d3-a456-426614174001' }
      })
    ).toMatchObject({
      checked: 2,
      passed: 0,
      failed: 2,
      problems: [
        { id: guide.metadata.id, code: 'unavailable' },
        { id: claim.metadata.id, code: 'unavailable' }
      ]
    })
    const stale = {
      ...query,
      records: [
        {
          id: guide.metadata.id,
          expectedRevision: 1,
          expectedHash: '0'.repeat(16),
          expectedLinks: [{ id: generated.metadata.id }]
        }
      ],
      limit: 1
    }
    expect(await fixture.store.query(stale, fixture.access)).toMatchObject({
      checked: 1,
      passed: 0,
      failed: 1,
      totalProblems: 3,
      problems: [{ id: guide.metadata.id, code: 'hash-mismatch' }],
      nextOffset: 1
    })
    expect(await fixture.store.query({ ...stale, offset: 2 }, fixture.access)).toMatchObject({
      problems: [{ id: guide.metadata.id, code: 'missing-expected-link' }],
      nextOffset: null
    })
    const first = await fixture.store.query(query, fixture.access)
    if (
      !first ||
      typeof first !== 'object' ||
      !('snapshot' in first) ||
      typeof first.snapshot !== 'string'
    ) {
      throw new Error('Verification did not return its snapshot')
    }
    const snapshot = first.snapshot
    const evidence = (await fixture.store.read(fixture.access)).evidence.get(claim.path)![0]!
    await writeFile(join(fixture.folder, 'private', evidence.path!), 'Changed retained source.')
    await expect(fixture.store.query({ ...query, snapshot }, fixture.access)).rejects.toThrow(
      'verification snapshot changed'
    )
    expect(await fixture.store.query(query, fixture.access)).toMatchObject({
      checked: 2,
      passed: 1,
      failed: 1,
      problems: [
        { id: claim.metadata.id, code: 'not-current' },
        { id: claim.metadata.id, code: 'invalid-evidence' }
      ]
    })
    expect(() =>
      fixture.store.query({ ...query, records: [records[0]!, records[0]!] }, fixture.access)
    ).toThrow('unique record IDs')
  } finally {
    await fixture.close()
  }
})
