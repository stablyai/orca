import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { expect, it } from 'vitest'
import { agentMemoryReferenceSchema } from '../../../shared/agent-memory/agent-memory-provider'
import { knowledgeQuerySchema } from '../../../shared/knowledge/knowledge-query'
import type { KnowledgeStoreAccess } from './knowledge-store'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

const pageSchema = z.object({
  hits: z.array(z.object({ reference: agentMemoryReferenceSchema, score: z.number() })),
  nextCursor: z.string().nullable()
})

it('fences memory reads and cursors to their provider, store, partition and indexed bytes', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const first = await fixture.page('Replay cutover guide')
    const second = await fixture.page('Replay cutover audit')
    await fixture.store.savePage(
      {
        ...fixture.fence(),
        ...fixture.target(first),
        body: Array.from({ length: 205 }, (_, i) => `Replay cutover line ${i + 1}`).join('\n')
      },
      fixture.access
    )
    const query = (input: unknown, access: KnowledgeStoreAccess = fixture.access) =>
      fixture.store.query(knowledgeQuerySchema.parse(input), access)
    expect(await query({ operation: 'memory_status' })).toEqual({ ready: true })
    const input = { operation: 'memory_search', query: 'replay cutover', limit: 1 }
    const page = pageSchema.parse(await query(input))
    expect(page.hits).toHaveLength(1)
    expect(page.nextCursor).not.toBeNull()
    const reference = page.hits[0]!.reference
    const rest = pageSchema.parse(await query({ ...input, cursor: page.nextCursor }))
    expect(rest.hits).toHaveLength(1)
    expect(rest.hits[0]!.reference.id).not.toBe(reference.id)
    expect(rest.nextCursor).toBeNull()
    expect(await query({ ...input, minScore: 1_000_000 })).toMatchObject({ hits: [] })
    await expect(query({ ...input, query: 'audit', cursor: page.nextCursor })).rejects.toThrow(
      'Memory search changed'
    )
    const guide = [...page.hits, ...rest.hits].find(
      (hit) => hit.reference.id === first.metadata.id
    )!
    const read = { operation: 'memory_read', reference: guide.reference }
    expect(await query(read)).toMatchObject({
      startLine: 1,
      endLine: 100,
      nextLine: 101,
      evidence: []
    })
    expect(await query({ ...read, startLine: 101, maxLines: 2 })).toMatchObject({
      text: 'Replay cutover line 101\nReplay cutover line 102',
      startLine: 101,
      endLine: 102,
      nextLine: 103
    })
    expect(() => knowledgeQuerySchema.parse({ ...read, maxLines: 201 })).toThrow()
    for (const change of [
      { providerId: 'other' },
      { storeId: 'other' },
      { revision: guide.reference.revision + 1 },
      { hash: '0'.repeat(64) },
      { indexSnapshot: '0'.repeat(64) }
    ]) {
      await expect(
        query({ ...read, reference: { ...guide.reference, ...change } })
      ).rejects.toThrow('Memory reference changed or is unavailable')
    }
    await expect(
      query(read, {
        ...fixture.access,
        scope: { visibility: 'conversation', sessionId: '123e4567-e89b-42d3-a456-426614174001' }
      })
    ).rejects.toThrow('Memory reference changed or is unavailable')
    const auditPath = join(fixture.folder, 'private', second.path)
    await writeFile(
      auditPath,
      (await readFile(auditPath, 'utf8')).replace('audit state.', 'audit updated.')
    )
    await expect(query(read)).rejects.toThrow('Memory reference changed or is unavailable')
    await expect(query({ ...input, cursor: page.nextCursor })).rejects.toThrow(
      'Memory reference changed or is unavailable'
    )
    await writeFile(join(fixture.folder, 'private', 'broken.md'), 'Not a valid knowledge record.')
    expect(await query({ operation: 'memory_status' })).toEqual({ ready: false })
    await expect(query(input)).rejects.toThrow('Memory projection is not ready')
  } finally {
    await fixture.close()
  }
})
