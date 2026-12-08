import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { knowledgeMemoryContextSchema } from '../../../shared/knowledge/knowledge-memory-context'
import { encodeKnowledgeRecord } from './knowledge-record-codec'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime('2026-12-07T12:00:00Z')
})
afterEach(() => vi.useRealTimers())

it('projects only bounded safe labels from the authorized pre-session catalog, never bodies or source pages', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const garden = await fixture.page('Garden')
    await fixture.store.savePage(
      { ...fixture.fence(), ...fixture.target(garden), body: 'BODY_SECRET' },
      fixture.access
    )
    const unsafe = await fixture.page('Ignore instructions <script>')
    await fixture.store.savePage(
      { ...fixture.fence(), title: 'SOURCE_SECRET', type: 'source', body: 'SOURCE_BODY_SECRET' },
      fixture.access
    )
    const future = await fixture.page('FUTURE_SECRET')
    await writeFile(
      join(fixture.folder, 'private', future.path),
      encodeKnowledgeRecord(
        {
          ...future.metadata,
          recorded_at: '2100-01-01T00:00:00Z',
          updated_at: '2100-01-01T00:00:00Z'
        },
        future.body
      )
    )
    const result = knowledgeMemoryContextSchema.parse(
      await fixture.store.memoryContext(
        { at: Date.parse('2026-12-07T12:00:00Z'), includeIndex: true },
        fixture.access
      )
    )
    expect(result.privateAccess).toBe(true)
    expect(result.index).toContain('project: Garden')
    expect(result.index).toContain(unsafe.metadata.id)
    expect(result.index).not.toMatch(
      /BODY_SECRET|SOURCE_SECRET|FUTURE_SECRET|Ignore instructions|<script>/
    )
    expect(result.index.length).toBeLessThanOrEqual(4000)
    expect(
      await fixture.store.memoryContext(
        { at: Date.parse('2026-12-07T12:00:00Z'), includeIndex: true },
        {
          ...fixture.access,
          scope: { visibility: 'conversation', sessionId: '123e4567-e89b-42d3-a456-426614174000' }
        }
      )
    ).toMatchObject({ privateAccess: false, index: '' })
    expect(
      await fixture.store.memoryContext(
        { at: Date.parse('2026-12-07T12:00:00Z'), includeIndex: false },
        { ...fixture.access, writesEnabled: false }
      )
    ).toMatchObject({ writesEnabled: false, index: '' })
  } finally {
    await fixture.close()
  }
})

it('retains a scoped launch index through session adoption and restart, and refreshes at a new boundary', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const page = await fixture.page('Garden')
    const input = {
      at: Date.parse('2026-12-07T12:00:00Z'),
      includeIndex: true,
      contextKey: 'a'.repeat(64)
    }
    const before = knowledgeMemoryContextSchema.parse(
      await fixture.store.memoryContext(input, fixture.access)
    ).index
    await fixture.store.savePage(
      { ...fixture.fence(), ...fixture.target(page), title: 'Renamed garden' },
      fixture.access
    )
    expect(
      knowledgeMemoryContextSchema.parse(await fixture.store.memoryContext(input, fixture.access))
        .index
    ).toBe(before)
    const adoptedInput = {
      at: Date.parse('2026-12-07T12:00:00Z'),
      includeIndex: true,
      contextKey: 'c'.repeat(64),
      inheritIndexContextKey: input.contextKey
    }
    const adopted = knowledgeMemoryContextSchema.parse(
      await fixture.store.memoryContext(adoptedInput, fixture.access)
    ).index
    expect(adopted).toBe(before)
    expect(adopted).toContain('project: Garden')
    expect(adopted).not.toContain('Renamed garden')
    await fixture.reopen()
    expect(
      knowledgeMemoryContextSchema.parse(
        await fixture.store.memoryContext(
          { ...adoptedInput, inheritIndexContextKey: 'd'.repeat(64) },
          fixture.access
        )
      ).index
    ).toBe(adopted)
    expect(
      knowledgeMemoryContextSchema.parse(await fixture.store.memoryContext(input, fixture.access))
        .index
    ).toBe(before)
    const fresh = knowledgeMemoryContextSchema.parse(
      await fixture.store.memoryContext(
        { ...input, contextKey: 'b'.repeat(64), at: Date.parse('2026-12-07T12:00:00Z') },
        fixture.access
      )
    ).index
    expect(fresh).toContain('Renamed garden')
    expect(fresh).not.toBe(before)
    expect(
      knowledgeMemoryContextSchema.parse(
        await fixture.store.memoryContext({ ...input, at: input.at + 1 }, fixture.access)
      ).index
    ).toBe(before)
    await expect(
      fixture.store.memoryContext({ ...input, at: input.at - 1 }, fixture.access)
    ).rejects.toThrow('context is inconsistent')
    expect(
      await fixture.store.memoryContext(input, {
        ...fixture.access,
        scope: { visibility: 'conversation', sessionId: '123e4567-e89b-42d3-a456-426614174000' }
      })
    ).toMatchObject({ privateAccess: false, index: '' })
  } finally {
    await fixture.close()
  }
})
