import { describe, expect, it } from 'vitest'
import { parseGridView, serializeGridView } from './grid-view-persistence'

describe('grid view persistence', () => {
  it('round-trips a saved view', () => {
    const snapshot = {
      columns: [['a', 'b'], ['c']],
      focused: true,
      returnWorkspaceId: 'b',
      hostByWorkspaceId: { c: 'ssh:box' as const },
      laterByWorkspaceId: { a: true as const }
    }
    // The "come back later" tags survive a restart with the grid.
    expect(parseGridView(serializeGridView(snapshot))).toEqual(snapshot)
  })

  it('cuts a saved view back to the limits and drops duplicates and junk', () => {
    const raw = JSON.stringify({
      columns: [['a', 'a', 'b', 'c', 'd'], [], [7, 'e'], ['f'], ['g'], ['h'], 'x'],
      focused: 'yes',
      returnWorkspaceId: 'gone',
      hostByWorkspaceId: { a: 'ssh:box', gone: 'ssh:box', b: 7 },
      later: ['b', 'gone', 7]
    })
    expect(parseGridView(raw)).toEqual({
      columns: [['a', 'b', 'c'], ['e'], ['f'], ['g']],
      focused: false,
      returnWorkspaceId: null,
      hostByWorkspaceId: { a: 'ssh:box' },
      laterByWorkspaceId: { b: true }
    })
  })

  it('ignores anything that is not a view of at least two workspaces', () => {
    expect(parseGridView(null)).toBeNull()
    expect(parseGridView('{not json')).toBeNull()
    expect(parseGridView(JSON.stringify({ columns: 'a' }))).toBeNull()
    expect(parseGridView(JSON.stringify({ columns: [['a']] }))).toBeNull()
  })
})
