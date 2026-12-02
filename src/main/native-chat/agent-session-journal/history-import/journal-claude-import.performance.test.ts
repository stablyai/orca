import { afterEach, describe, expect, it, vi } from 'vitest'
import { createClaudeBranchIndex, TOOL_RESULT, TURN } from './journal-claude-branch-index'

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
})
