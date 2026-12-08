import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { knowledgeMutationSchema } from '../../../shared/knowledge/knowledge-mutation'
import { encodeKnowledgeRecord } from './knowledge-record-codec'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

it('moves a whole section, its links, cited evidence and linked claim subjects in one replayable publication without changing other prose', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    let source = await fixture.page('Source')
    const orchard = await fixture.page('Orchard')
    const claim = await fixture.remember(source, 'The garden opens in spring.')
    const detail = `## Detail\nThe garden opens in spring.\n\n\`[Orchard](orchard.md#care "Keep title")\`\n\n[Orchard](orchard.md#care "Keep title")\n[[${claim.metadata.id}|Decision]]\n\n\`[Orchard](orchard.md)\`\n\n### Subsection\nPreserve this verbatim.\n\n`
    const body = `## State\nKeep this.\n\n${detail}## Next\nKeep this too.\n`
    await fixture.store.savePage(
      {
        ...fixture.fence(),
        ...fixture.target(source),
        body,
        evidence: [{ ...claim.metadata.evidence![0]!, quote: 'The garden opens in spring.' }],
        metadata: { custom: { nested: 'preserved' } }
      },
      fixture.access
    )
    source = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === source.metadata.id
    )!
    const input = knowledgeMutationSchema.parse({
      operation: 'extract_section',
      ...fixture.fence(),
      source: fixture.target(source),
      sectionStart: body.indexOf('## Detail'),
      destination: { title: 'Garden detail', type: 'concept' },
      summary: 'Details moved.',
      reason: 'Reduce the source read cost'
    })
    await expect(
      fixture.store.mutate(input, {
        ...fixture.access,
        assertCurrent: () => {
          if (
            fixture.journal.mutation(input.requestId)?.receipt.state === 'pending' &&
            readFileSync(join(fixture.folder, 'private', source.path), 'utf8').includes(
              'Details moved.'
            )
          ) {
            throw new Error('Fixture interruption after source installation')
          }
        }
      })
    ).rejects.toThrow('after source installation')
    expect(fixture.journal.mutation(input.requestId)!.receipt.state).toBe('pending')
    await expect(fixture.store.read(fixture.access)).rejects.toThrow('publication')
    await fixture.reopen()
    const receipt = await fixture.store.mutate(input, fixture.access)
    expect(receipt.state).toBe('published')
    expect(receipt.items).toHaveLength(3)
    const catalog = await fixture.store.read(fixture.access)
    const destination = catalog.current.find((record) => record.metadata.title === 'Garden detail')!
    const shrunk = catalog.current.find((record) => record.metadata.id === source.metadata.id)!
    const relinked = catalog.current.find((record) => record.metadata.id === claim.metadata.id)!
    expect(destination.body).toBe(
      detail.replace(
        '\n[Orchard](orchard.md#care "Keep title")',
        '\n[Orchard](<../../projects/orchard.md#care> "Keep title")'
      )
    )
    expect(destination.metadata.evidence).toMatchObject([
      { source: claim.metadata.evidence![0]!.source, quote: 'The garden opens in spring.' }
    ])
    expect(shrunk.body).toBe(
      '## State\nKeep this.\n\n## Detail\n\nDetails moved. See [Garden detail](<../wiki/concepts/garden-detail.md>).\n\n## Next\nKeep this too.\n'
    )
    expect(shrunk.metadata.custom).toEqual({ nested: 'preserved' })
    expect(relinked.body).toBe('The garden opens in spring.')
    expect(relinked.metadata.entities).toEqual([destination.metadata.id, source.metadata.id])
    expect(relinked.metadata.lifecycle).toBe('active')
    expect(relinked.metadata.revision).toBe(2)
    expect(catalog.current.find((record) => record.metadata.id === orchard.metadata.id)!.raw).toBe(
      orchard.raw
    )
    const accepted = fixture.journal.mutation(input.requestId)!
    expect(accepted.plan.changes).toHaveLength(4)
    expect(accepted.plan.changes[0]!.beforeBytesBase64).toBe(
      Buffer.from(source.raw).toString('base64')
    )
    await fixture.reopen()
    expect(await fixture.store.mutate(input, fixture.access)).toEqual(receipt)
    expect(
      (await fixture.store.read(fixture.access)).current.find(
        (record) => record.metadata.id === claim.metadata.id
      )!.metadata.revision
    ).toBe(2)
    await expect(
      fixture.store.mutate({ ...input, requestId: fixture.fence().requestId }, fixture.access)
    ).rejects.toThrow('changed')
  } finally {
    await fixture.close()
  }
})

it('rejects link reinterpretation and over-budget destinations before accepting any publication', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    let source = await fixture.page('Source')
    const orchard = await fixture.page('Orchard')
    const body = `## State\n[Outside][tree]\n\n## Move\n[Inside][tree]\n\n## Keep\n[tree]: orchard.md\n`
    await fixture.store.savePage(
      { ...fixture.fence(), ...fixture.target(source), body },
      fixture.access
    )
    source = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === source.metadata.id
    )!
    const input = knowledgeMutationSchema.parse({
      operation: 'extract_section',
      ...fixture.fence(),
      source: fixture.target(source),
      sectionStart: body.indexOf('## Move'),
      destination: { title: 'Unsafe move', type: 'concept' },
      summary: 'Moved.',
      reason: 'Move a section'
    })
    await expect(fixture.store.mutate(input, fixture.access)).rejects.toThrow('change link targets')
    expect(fixture.journal.mutation(input.requestId)).toBeNull()
    expect(
      (await fixture.store.read(fixture.access)).current.find(
        (record) => record.metadata.id === source.metadata.id
      )!.raw
    ).toBe(source.raw)
    const huge = `## Move\n${'x'.repeat(24000)}\n\n## Keep\nKeep.\n`
    await writeFile(
      join(fixture.folder, 'private', source.path),
      encodeKnowledgeRecord(source.metadata, huge)
    )
    source = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === source.metadata.id
    )!
    const budget = knowledgeMutationSchema.parse({
      ...input,
      ...fixture.fence(),
      source: fixture.target(source),
      sectionStart: 0
    })
    expect(await fixture.store.mutate(budget, fixture.access)).toMatchObject({
      state: 'rejected',
      budget: { pages: [{ currentChars: 0, budgetChars: 24000 }] }
    })
    expect(fixture.journal.mutation(budget.requestId)).toBeNull()
    const after = await fixture.store.read(fixture.access)
    expect(after.current).toHaveLength(2)
    expect(after.current.find((record) => record.metadata.id === source.metadata.id)!.raw).toBe(
      source.raw
    )
    expect(after.current.find((record) => record.metadata.id === orchard.metadata.id)!.raw).toBe(
      orchard.raw
    )
    const openCode = await fixture.store.savePage(
      { ...fixture.fence(), title: 'Open code', type: 'concept', body: '```md\n' },
      fixture.access
    )
    const closedSource = '## State\n[[Open code]]\n\n## Move\n[[Orchard]]\n'
    await fixture.store.savePage(
      { ...fixture.fence(), ...fixture.target(source), body: closedSource },
      fixture.access
    )
    const ready = await fixture.store.read(fixture.access)
    source = ready.current.find((record) => record.metadata.id === source.metadata.id)!
    const codeTarget = ready.current.find(
      (record) => record.metadata.id === openCode.items![0]!.id
    )!
    const codeMove = knowledgeMutationSchema.parse({
      ...input,
      ...fixture.fence(),
      source: fixture.target(source),
      sectionStart: closedSource.indexOf('## Move'),
      destination: fixture.target(codeTarget)
    })
    await expect(fixture.store.mutate(codeMove, fixture.access)).rejects.toThrow(
      'change link targets'
    )
    expect(fixture.journal.mutation(codeMove.requestId)).toBeNull()
    expect(
      (await fixture.store.read(fixture.access)).current.find(
        (record) => record.metadata.id === source.metadata.id
      )!.raw
    ).toBe(source.raw)
  } finally {
    await fixture.close()
  }
})
