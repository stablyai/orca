import * as crypto from 'node:crypto'
import { createCodexJournalTranslatorWriters } from '../../../codex/structured/journal/codex-structured-journal-translation-writers'
import { expect, it, vi } from 'vitest'
import { createCodexProviderActivityReader } from './provider-frame-activity'

// #70440: serial completions grew an unbounded set and equal labels rescanned every item.
const progress = 'item/mcpToolCall/progress'
it.each([1000, 10000])('bounds replay protection across %i serial completions', (count) => {
  const read = createCodexProviderActivityReader()
  const complete = (id: string, type: string) => read('item/completed', { item: { id, type } })
  const late = { itemId: 'closed', message: 'Late' }
  complete('closed', 'mcpToolCall')
  expect(read(progress, late)).toBeUndefined()
  let oversizedUpdate: ReturnType<typeof read>
  let peak = 0
  let bytes = 0
  const add = Set.prototype.add
  const spy = vi.spyOn(Set.prototype, 'add').mockImplementation(function (
    this: Set<unknown>,
    value: unknown
  ) {
    if (typeof value === 'string' && value.startsWith('serial-')) {
      peak = Math.max(peak, this.size + 1)
      bytes += Buffer.byteLength(value)
    }
    return add.call(this, value)
  })
  try {
    for (let i = 0; i < count; i++) {
      complete(`serial-${i}`, i % 2 ? 'commandExecution' : 'agentMessage')
    }
    const oversized = `serial-${'x'.repeat(20000)}`
    const other = createCodexProviderActivityReader()
    other('item/completed', { item: { type: 'reasoning', id: oversized } })
    oversizedUpdate = other(progress, { itemId: oversized, message: 'Late' })
  } finally {
    spy.mockRestore()
  }
  expect(read(progress, late)).toBeUndefined()
  expect(oversizedUpdate).toBeUndefined()
  expect(read(progress, { ...late, itemId: 'serial-0' })).toBeUndefined()
  expect(read(progress, { ...late, itemId: `serial-${count - 1}` })).toBeUndefined()
  expect(read(progress, { itemId: 'fresh', message: 'Scanning' })).toEqual({ text: 'Scanning' })
  expect(createCodexProviderActivityReader()(progress, late)).toEqual({ text: 'Late' })
  read('error', { willRetry: true, error: { message: 'Reconnecting... 1/3' } })
  expect(read('item/started', { item: { id: 'serial-0', type: 'agentMessage' } })).toBeUndefined()
  expect(read('item/started', { item: { id: 'fresh-prose', type: 'agentMessage' } })).toEqual({
    text: 'Scanning'
  })
  expect(peak).toBeLessThanOrEqual(256)
  expect(bytes).toBeLessThanOrEqual(16384)
})

vi.mock('node:crypto', async (original) => {
  const actual = await original<typeof crypto>()
  return { ...actual, createHash: vi.fn(actual.createHash) }
})

it.each([1000, 10000])(
  'allocates no hashes or digest buffers after overflow across %i completions',
  (count) => {
    const read = createCodexProviderActivityReader()
    const complete = (id: string) =>
      read('item/completed', { item: { type: 'commandExecution', id } })
    for (let i = 0; i < 257; i++) {
      complete(`warm-${i}`)
    }
    vi.mocked(crypto.createHash).mockClear()
    const digest = vi.spyOn(crypto.Hash.prototype, 'digest')
    try {
      for (let i = 0; i < count; i++) {
        complete(`command-${i}`)
      }
      expect(read(progress, { itemId: 'command-0', message: 'Late' })).toBeUndefined()
      expect(read(progress, { itemId: 'fresh', message: 'Fresh' })).toEqual({ text: 'Fresh' })
      expect([vi.mocked(crypto.createHash).mock.calls.length, digest.mock.calls.length]).toEqual([
        0, 0
      ])
    } finally {
      digest.mockRestore()
    }
  }
)

it.each([26, 256])(
  'avoids scanning %i candidates for older completions and equal labels',
  (width) => {
    const read = createCodexProviderActivityReader()
    const report = (i: number, message = 'Scanning') =>
      read(progress, { itemId: String(i), message })
    for (let i = 0; i < width; i++) {
      report(i)
    }
    const walks = [
      vi.spyOn(Map.prototype, 'values'),
      vi.spyOn(Map.prototype, Symbol.iterator),
      vi.spyOn(Map.prototype, 'entries'),
      vi.spyOn(Map.prototype, 'forEach')
    ]
    const updates: ReturnType<typeof read>[] = []
    let scans = 0
    try {
      for (let i = 0; i < 1000; i++) {
        updates.push(
          read('item/completed', { item: { id: String(i), type: 'mcpToolCall' } }),
          report(i + width)
        )
      }
      scans = walks.reduce((sum, spy) => sum + spy.mock.calls.length, 0)
    } finally {
      walks.forEach((spy) => spy.mockRestore())
    }
    expect(updates.filter((update) => update !== undefined)).toEqual([])
    expect(report(1000, 'Promoted')).toEqual({ text: 'Promoted' })
    expect(report(1000, 'Promoted')).toBeUndefined()
    expect(read('item/completed', { item: { id: '1000', type: 'mcpToolCall' } })).toEqual({
      text: 'Scanning'
    })
    expect(scans).toBe(0)
  }
)

// #70440: late dispatch proof used to copy the entire active turn set.
it.each([100, 1000])(
  'confirms only the latest of %i active turns without walking them',
  (width) => {
    const updates: string[] = []
    const { activeTurns, recentTurns, activity, publishActivity } =
      createCodexJournalTranslatorWriters({
        primaryThreadId: () => 'root',
        sink: {
          appendItem: () => {},
          appendTombstone: () => {},
          publish: () => {},
          setActivity: (value) => {
            if (value) {
              updates.push(value.turnId)
            }
          }
        }
      })
    for (let i = 0; i < width - 1; i++) {
      activeTurns.remember('root', String(i))
    }
    recentTurns.recordSettlement('pending')
    activity.start('root', 'pending', false)
    activeTurns.remember('root', 'pending')
    const active = activeTurns.byThread.get('root')!
    const iterate = active[Symbol.iterator].bind(active)
    let opens = 0
    let visits = 0
    const spy = vi
      .spyOn(active, Symbol.iterator)
      .mockImplementation(function* (): SetIterator<string> {
        opens++
        for (const id of iterate()) {
          visits++
          yield id
        }
        return undefined
      })
    try {
      for (const turnId of ['pending', '0']) {
        activity.start('root', turnId, true)
        publishActivity(
          {
            threadId: 'root',
            method: progress,
            params: { turnId, itemId: 'tool', message: 'Fresh' }
          },
          { accepted: true }
        )
      }
      activeTurns.forget('root', String(width - 2))
      activeTurns.forget('root', 'pending')
      expect(activeTurns.current('root')).toBe(String(width - 3))
    } finally {
      spy.mockRestore()
    }
    expect(updates).toEqual(['pending'])
    expect([opens, visits]).toEqual([0, 0])
  }
)
