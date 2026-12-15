import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AutomationQueueStore } from './automation-queue-store'

let dir = ''
const path = (): string => join(dir, 'automation-queues.json')

function labels(items: { label: string }[]): string[] {
  return items.map((item) => item.label)
}

describe('AutomationQueueStore', () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'topo-automation-queue-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('adds in order, inserts at an index and infers the source from a resume workspace', async () => {
    const store = new AutomationQueueStore(path, () => 1000)
    await store.add('auto-1', { label: 'OP-1' })
    const resume = await store.add('auto-1', { label: 'OP-2', worktreeId: 'repo::/wt' })
    await store.add('auto-1', { label: 'OP-0', title: 'First' }, 0)

    expect(labels(await store.list('auto-1'))).toEqual(['OP-0', 'OP-1', 'OP-2'])
    expect(resume).toMatchObject({ source: 'resume', worktreeId: 'repo::/wt', addedAt: 1000 })
    expect(await store.list('auto-2')).toEqual([])
  })

  it('moves and removes items', async () => {
    const store = new AutomationQueueStore(path)
    const a = await store.add('auto-1', { label: 'A' })
    await store.add('auto-1', { label: 'B' })
    const c = await store.add('auto-1', { label: 'C' })

    expect(labels(await store.move('auto-1', c.id, 0))).toEqual(['C', 'A', 'B'])
    expect(labels(await store.move('auto-1', c.id, 99))).toEqual(['A', 'B', 'C'])
    expect(await store.remove('auto-1', a.id)).toBe(true)
    expect(await store.remove('auto-1', a.id)).toBe(false)
    expect(labels(await store.list('auto-1'))).toEqual(['B', 'C'])
    await expect(store.move('auto-1', 'missing', 0)).rejects.toThrow('Queue item not found.')
  })

  it('hands each item to exactly one of several concurrent next calls', async () => {
    const store = new AutomationQueueStore(path)
    await store.add('auto-1', { label: 'A' })
    await store.add('auto-1', { label: 'B' })

    const taken = await Promise.all([
      store.next('auto-1'),
      store.next('auto-1'),
      store.next('auto-1')
    ])

    expect(taken.map((item) => item?.label ?? null)).toEqual(['A', 'B', null])
    expect(await store.list('auto-1')).toEqual([])
    expect(labels(await store.taken('auto-1'))).toEqual(['B', 'A'])
  })

  it('persists every mutation so a fresh store reads the same queue', async () => {
    const first = new AutomationQueueStore(path)
    await first.add('auto-1', { label: 'A', note: 'paused before' })
    await first.add('auto-1', { label: 'B' })
    await first.next('auto-1')

    const reopened = new AutomationQueueStore(path)
    expect(await reopened.list('auto-1')).toEqual([
      expect.objectContaining({ label: 'B', source: 'todo' })
    ])
    expect(labels(await reopened.taken('auto-1'))).toEqual(['A'])
    expect(JSON.parse(readFileSync(path(), 'utf8'))).toMatchObject({ version: 1 })
  })

  it('drops a deleted automation queue and survives an unreadable file', async () => {
    const store = new AutomationQueueStore(path)
    await store.add('auto-1', { label: 'A' })
    await store.forget('auto-1')
    expect(await new AutomationQueueStore(path).list('auto-1')).toEqual([])

    const missing = new AutomationQueueStore(() => join(dir, 'nope', 'missing.json'))
    expect(await missing.list('auto-1')).toEqual([])
  })
})
