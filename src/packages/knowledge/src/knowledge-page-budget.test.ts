import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { knowledgeMutationSchema } from '../../../shared/knowledge/knowledge-mutation'
import { encodeKnowledgeRecord } from './knowledge-record-codec'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

it('uses the fenced authored-link graph to reject hub growth atomically while oversized pages can shrink', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    let hub = await fixture.page('Hub')
    for (let index = 0; index < 19; index++) {
      await fixture.page(`Page${index.toString().padStart(2, '0')}`)
    }
    const body = `## State\n${Array.from({ length: 10 }, (_, index) => `[[Page${index.toString().padStart(2, '0')}]]`).join('\n')}`
    await fixture.store.savePage(
      { ...fixture.fence(), ...fixture.target(hub), body },
      fixture.access
    )
    hub = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === hub.metadata.id
    )!
    const request = { ...fixture.fence(), ...fixture.target(hub), body: 'x'.repeat(12001) }
    const rejected = await fixture.store.savePage(request, fixture.access)
    expect(rejected).toMatchObject({
      state: 'rejected',
      budget: {
        pages: [
          {
            currentChars: 118,
            attemptedChars: 12001,
            budgetChars: 12000,
            hub: { hub: true, degree: 10, percentile: 95, pages: 20 },
            sections: [
              {
                heading: 'State',
                start: 0,
                end: 118,
                candidates: [
                  { linked: true, headroomChars: 23978 },
                  { linked: true, headroomChars: 23978 },
                  { linked: true, headroomChars: 23978 }
                ]
              }
            ]
          }
        ]
      }
    })
    expect(fixture.journal.mutation(request.requestId)).toBeNull()
    expect(
      (await fixture.store.read(fixture.access)).current.find(
        (record) => record.metadata.id === hub.metadata.id
      )?.hash
    ).toBe(hub.hash)
    await writeFile(
      join(fixture.folder, 'private', hub.path),
      encodeKnowledgeRecord(hub.metadata, `${body}\n${'x'.repeat(50000)}`)
    )
    hub = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === hub.metadata.id
    )!
    expect(
      await fixture.store.mutate(
        knowledgeMutationSchema.parse({
          ...fixture.fence(),
          operation: 'edit_body',
          ...fixture.target(hub),
          start: hub.body.length - 1,
          end: hub.body.length,
          replacement: ''
        }),
        fixture.access
      )
    ).toMatchObject({ state: 'published' })
    const oversized = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === hub.metadata.id
    )!
    expect(oversized.body.length).toBe(50118)
  } finally {
    await fixture.close()
  }
})
