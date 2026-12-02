import { afterEach, describe, expect, it, vi } from 'vitest'
import { createClaudeBranchIndex, NOT_LEAF, TOOL_RESULT, TURN } from './journal-claude-branch-index'

// Perf contract for PR #54411: linked tool-result recovery must not copy chain-wide state per group.

afterEach(() => {
  vi.restoreAllMocks()
})

function parallelToolGroups(groups: number) {
  const index = createClaudeBranchIndex()
  let at = 0
  let parent: string | null = null
  const add = (uuid: string, flags: number, tools = {}, message: string | null = null) =>
    index.add([at, 1, at++], uuid, parent, message, flags, {
      uses: [],
      results: [],
      source: null,
      ...tools
    })
  for (let group = 0; group < groups; group++) {
    add(`u${group}`, TURN)
    const turn = `u${group}`
    parent = turn
    // Two fragments of one message answer in parallel; the chain follows the second.
    add(`f1-${group}`, TURN, { uses: [`t1-${group}`] }, `m${group}`)
    add(`f2-${group}`, TURN, { uses: [`t2-${group}`] }, `m${group}`)
    add(`r1-${group}`, TURN | TOOL_RESULT, { results: [`t1-${group}`], source: `f1-${group}` })
    parent = `f2-${group}`
    add(`r2-${group}`, TURN | TOOL_RESULT, { results: [`t2-${group}`] })
    parent = `r2-${group}`
    add(`a${group}`, TURN, {}, `n${group}`)
    parent = `a${group}`
  }
  return index
}

describe('Claude history import perf contracts', () => {
  it('recovers linked tool results with set work linear in parallel-tool groups', () => {
    const adds = (groups: number) => {
      const index = parallelToolGroups(groups)
      const spy = vi.spyOn(Set.prototype, 'add')
      const selected = index.select()
      const count = spy.mock.calls.length
      spy.mockRestore()
      // Every group keeps all six rows: the linked result is recovered.
      expect(selected.length / 3).toBe(groups * 6)
      return count
    }
    // Copying the chain-wide covered set into each group made this 10x input cost 100x.
    expect(adds(100)).toBe(400)
    expect(adds(1000)).toBe(4000)
  })

  it.each([
    [100, 12_000],
    [1000, 120_000]
  ])('walks %i logical compactions with linear parent work', (compactions, maxLookups) => {
    // #54411 dropped the history behind a logical parent rather than traversing it.
    const index = createClaudeBranchIndex()
    const tools = { uses: [], results: [], source: null }
    let offset = 0
    let tip: string | null = null
    for (let i = 0; i < compactions; i++) {
      const prefix = `u${i}`
      const kept = `k${i}`
      const boundary = `b${i}`
      const summary = `s${i}`
      index.add([offset, 1, offset++], prefix, tip, null, TURN, tools)
      index.add([offset, 1, offset++], kept, prefix, null, TURN, tools)
      index.add([offset, 1, offset++], boundary, null, null, 0, tools, kept)
      index.add([offset, 1, offset++], summary, boundary, null, TURN, tools)
      tip = `tip${i}`
      index.add([offset, 1, offset++], tip, summary, null, TURN, tools)
      index.relink(summary, [kept], boundary)
    }
    const get = vi.spyOn(Map.prototype, 'get')
    const selected = index.select()
    const lookups = get.mock.calls.length
    get.mockRestore()
    expect(selected.length / 3).toBe(compactions * 5)
    expect(lookups).toBeLessThanOrEqual(maxLookups)
  })

  it.each([100, 1_000])('bounds relink work for %i anchors and migrating siblings', (count) => {
    const index = createClaudeBranchIndex()
    const tools = { uses: [], results: [], source: null }
    let offset = 0
    const add = (
      uuid: string,
      parent: string | null,
      flags = TURN,
      logicalParent: string | null = null
    ) => index.add([offset, 1, offset++], uuid, parent, null, flags, tools, logicalParent)
    add('anchor-0', null)
    for (let i = 0; i < count; i++) {
      add(`head-${i}`, `anchor-${i}`)
      add(`anchor-${i + 1}`, `head-${i}`)
      add(`sibling-${i}`, 'anchor-0', NOT_LEAF)
      index.relink(`anchor-${i}`, { head: `head-${i}`, tail: `anchor-${i + 1}` }, null)
    }
    const activeStart = offset
    add('kept', null)
    add('boundary', null, 0, 'kept')
    add('summary', 'boundary')
    index.relink('summary', ['kept'], 'boundary')
    add('recent', 'summary')

    const get = vi.spyOn(Map.prototype, 'get')
    const selected = index.select()
    const lookups = get.mock.calls.length
    get.mockRestore()
    expect(Array.from(selected).filter((_, at) => at % 3 === 0)).toEqual([
      activeStart,
      activeStart + 1,
      activeStart + 2,
      activeStart + 3
    ])
    // Each indexed row or relink takes bounded lookups even when siblings share a long redirect chain.
    expect(lookups).toBeLessThanOrEqual(offset * 20)
  })
})
