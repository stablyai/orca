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
