import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { knowledgeRelinkSchema } from '../../../shared/knowledge/knowledge-relink'
import { knowledgeMutationSchema } from '../../../shared/knowledge/knowledge-mutation'
import { knowledgeRememberSchema } from '../../../shared/knowledge/knowledge-remember'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

it('relinks only retained remembered claims with clear entity subjects and preserves their content', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const saved = await fixture.store.remember(
      knowledgeRememberSchema.parse({
        requestId: '123E4567-E89B-42D3-A456-426614174000',
        attribution: 'Seeded owner conversation',
        excerpt:
          'A source decision, a hint, a garden preference, an ambiguous alias and unrelated notes.',
        items: [
          {
            text: 'This decision cites a page.',
            kind: 'decision',
            origin: 'source',
            infer_subject: false
          },
          {
            text: 'This record has a subject hint.',
            about: 'Replay guide',
            kind: 'fact',
            origin: 'source',
            infer_subject: false
          },
          {
            text: 'Prefer Community garden in spring.',
            kind: 'preference',
            origin: 'user_belief',
            infer_subject: false
          },
          {
            text: 'Prefer Shared alias.',
            kind: 'preference',
            origin: 'user_belief',
            infer_subject: false
          },
          {
            text: 'Prefer Community garden with Delta.',
            kind: 'preference',
            origin: 'user_belief',
            infer_subject: false
          },
          {
            text: 'Nothing names any entity.',
            kind: 'fact',
            origin: 'source',
            infer_subject: false
          },
          { text: 'Review Source book.', kind: 'fact', origin: 'source', infer_subject: false }
        ]
      }),
      fixture.access
    )
    const garden = await fixture.page('Community garden')
    const guide = await fixture.page('Replay guide')
    await fixture.page('Delta project', {}, ['Shared alias'])
    await fixture.page('Gamma project', {}, ['Shared alias'])
    await fixture.store.savePage(
      {
        ...fixture.fence(),
        title: 'Source book',
        type: 'media',
        body: 'A retained reading page is not an entity.'
      },
      fixture.access
    )
    const original = (await fixture.store.read(fixture.access)).current.filter(
      (record) => record.metadata.kind === 'claim'
    )
    const sourceClaim = original.find((record) => record.body === 'This decision cites a page.')!
    await fixture.store.mutate(
      knowledgeMutationSchema.parse({
        ...fixture.fence(),
        operation: 'annotate',
        ...fixture.target(sourceClaim),
        reason: 'Seed explicit source context',
        annotations: { source_page: garden.metadata.id }
      }),
      fixture.access
    )
    const alreadyLinked = await fixture.remember(garden, 'Keep the garden decision already linked.')
    const withdrawn = await fixture.remember(garden, 'This old garden decision is withdrawn.')
    await fixture.store.mutate(
      knowledgeMutationSchema.parse({
        ...fixture.fence(),
        operation: 'withdraw',
        ...fixture.target(withdrawn),
        reason: 'Seed withdrawal'
      }),
      fixture.access
    )
    const uploadId = fixture.fence().requestId
    const upload = await fixture.store.attach(
      {
        requestId: uploadId,
        expectedVaultId: fixture.fence().expectedVaultId,
        filename: 'excerpt.txt',
        offset: 0,
        bytesBase64: Buffer.from('Community garden from a non-remember upload.').toString('base64'),
        final: true,
        attribution: 'Seeded uploaded source'
      },
      fixture.access
    )
    if (typeof upload !== 'object' || upload === null || !('evidence' in upload)) {
      throw new Error('Fixture upload did not retain evidence')
    }
    const unremembered = await fixture.store.mutate(
      knowledgeMutationSchema.parse({
        ...fixture.fence(),
        operation: 'create_claim',
        input: {
          kind: 'claim',
          claim_kind: 'fact',
          assertion_origin: 'source',
          body: 'Community garden from a non-remember upload.',
          evidence: [upload.evidence]
        }
      }),
      fixture.access
    )
    const manifest = await readFile(join(fixture.folder, 'vault.json'), 'utf8')
    const preview = await fixture.store.relink(knowledgeRelinkSchema.parse({}), {
      ...fixture.access,
      writesEnabled: false
    })
    expect(preview).toMatchObject({
      dryRun: true,
      resumed: 0,
      visited: 7,
      linked: 0,
      wouldLink: 3,
      ambiguous: 2,
      noSubject: 2,
      nextCursor: null,
      itemsTruncated: false
    })
    expect(
      preview.items
        .filter((item) => item.state === 'would_link')
        .map((item) => item.via)
        .sort()
    ).toEqual(['hint', 'mention', 'page'])
    expect(await readFile(join(fixture.folder, 'vault.json'), 'utf8')).toBe(manifest)
    await expect(
      fixture.store.relink(knowledgeRelinkSchema.parse({ dryRun: false }), {
        ...fixture.access,
        writesEnabled: false
      })
    ).rejects.toThrow('writes are disabled')
    const first = await fixture.store.relink(
      knowledgeRelinkSchema.parse({ limit: 1 }),
      fixture.access
    )
    expect(first.nextCursor).not.toBeNull()
    await expect(
      fixture.store.relink(
        knowledgeRelinkSchema.parse({ dryRun: false, cursor: first.nextCursor }),
        fixture.access
      )
    ).rejects.toThrow('different partition or mode')
    await expect(
      fixture.store.relink(knowledgeRelinkSchema.parse({ cursor: first.nextCursor }), {
        ...fixture.access,
        scope: { visibility: 'conversation', sessionId: '10000000-0000-4000-8000-000000000001' }
      })
    ).rejects.toThrow('different partition')
    let cursor: string | null = null
    let visited = 0
    let linked = 0
    do {
      const page = await fixture.store.relink(
        knowledgeRelinkSchema.parse({ dryRun: false, limit: 1, cursor: cursor ?? undefined }),
        fixture.access
      )
      visited += page.visited
      linked += page.linked
      cursor = page.nextCursor
    } while (cursor)
    expect({ visited, linked }).toEqual({ visited: 7, linked: 3 })
    const catalog = await fixture.store.read(fixture.access)
    expect(catalog.diagnostics).toEqual([])
    for (const before of original) {
      const record = catalog.current.find(
        (candidate) => candidate.metadata.id === before.metadata.id
      )!
      expect(record.body).toBe(before.body)
      expect(record.metadata.evidence).toEqual(before.metadata.evidence)
      expect(record.metadata.assertion_origin).toBe(before.metadata.assertion_origin)
    }
    const byBody = new Map(catalog.current.map((record) => [record.body, record]))
    expect(byBody.get('This decision cites a page.')!.metadata.entities).toEqual([
      garden.metadata.id
    ])
    expect(byBody.get('This record has a subject hint.')!.metadata.entities).toEqual([
      guide.metadata.id
    ])
    expect(byBody.get('Prefer Community garden in spring.')!.metadata.entities).toEqual([
      garden.metadata.id
    ])
    expect(byBody.get('Prefer Shared alias.')!.metadata.entities).toBeUndefined()
    expect(byBody.get('Prefer Community garden with Delta.')!.metadata.entities).toBeUndefined()
    expect(byBody.get('Nothing names any entity.')!.metadata.entities).toBeUndefined()
    expect(byBody.get('Review Source book.')!.metadata.entities).toBeUndefined()
    expect(
      catalog.current.find((record) => record.metadata.id === alreadyLinked.metadata.id)!.metadata
        .revision
    ).toBe(1)
    expect(
      catalog.current.find((record) => record.metadata.id === unremembered.items![0]!.id)!.metadata
        .entities
    ).toBeUndefined()
    expect(saved.items).toHaveLength(7)
    const after = await readFile(join(fixture.folder, 'vault.json'), 'utf8')
    await fixture.reopen()
    const repeated = await fixture.store.relink(
      knowledgeRelinkSchema.parse({ dryRun: false }),
      fixture.access
    )
    expect(repeated).toMatchObject({ visited: 4, linked: 0, ambiguous: 2, noSubject: 2 })
    expect(await readFile(join(fixture.folder, 'vault.json'), 'utf8')).toBe(after)
    expect(knowledgeRelinkSchema.safeParse({ limit: 501 }).success).toBe(false)
  } finally {
    await fixture.close()
  }
})

it('recovers the original relink after interruption without a second annotation or partial reads', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const remembered = await fixture.store.remember(
      knowledgeRememberSchema.parse({
        attribution: 'Seeded conversation',
        excerpt: 'Prefer Community garden in spring.',
        items: [
          {
            text: 'Prefer Community garden in spring.',
            kind: 'preference',
            origin: 'user_belief',
            infer_subject: false
          }
        ]
      }),
      fixture.access
    )
    const claim = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === remembered.items![0]!.id
    )!
    const garden = await fixture.page('Community garden')
    const path = join(fixture.folder, 'private', claim.path)
    const before = await readFile(path, 'utf8')
    await expect(
      fixture.store.relink(knowledgeRelinkSchema.parse({ dryRun: false }), {
        ...fixture.access,
        assertCurrent: () => {
          if (readFileSync(path, 'utf8') !== before) {
            throw new Error('Fixture authority revoked after relink install')
          }
        }
      })
    ).rejects.toThrow('revoked after relink install')
    await expect(fixture.store.read(fixture.access)).rejects.toThrow('no partial catalog returned')
    await fixture.reopen()
    await expect(
      fixture.store.relink(knowledgeRelinkSchema.parse({}), fixture.access)
    ).rejects.toThrow('no partial catalog returned')
    const recovered = await fixture.store.relink(
      knowledgeRelinkSchema.parse({ dryRun: false }),
      fixture.access
    )
    expect(recovered).toMatchObject({ resumed: 1, visited: 0, linked: 0 })
    const after = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === claim.metadata.id
    )!
    expect(after.metadata.revision).toBe(2)
    expect(after.metadata.entities).toEqual([garden.metadata.id])
    expect(after.body).toBe(claim.body)
    expect(after.metadata.evidence).toEqual(claim.metadata.evidence)
    const checkpoint = await readFile(join(fixture.folder, 'vault.json'), 'utf8')
    expect(
      await fixture.store.relink(knowledgeRelinkSchema.parse({ dryRun: false }), fixture.access)
    ).toMatchObject({ resumed: 0, visited: 0, linked: 0 })
    expect(await readFile(join(fixture.folder, 'vault.json'), 'utf8')).toBe(checkpoint)
  } finally {
    await fixture.close()
  }
})
