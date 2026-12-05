import { describe, expect, it } from 'vitest'
import { formatJsonLine } from './json-line'
import { projectRows } from './row-field-projection'

const rows = [
  {
    path: '/a',
    branch: 'main',
    linkedPR: null,
    agents: [
      { state: 'working', prompt: 'p1', wait: { kind: 'input' } },
      { state: 'done', prompt: 'p2', wait: null }
    ]
  },
  { path: '/b', branch: 'dev', linkedPR: { number: 7, state: 'open' }, agents: [], bot: 'ops' }
]

describe('projectRows', () => {
  it('keeps only the named paths, applying a path through a list to each item', () => {
    const projection = projectRows(rows, 'path, agents.state,agents.wait.kind,linkedPR.number,bot')
    expect(projection.rows).toEqual([
      {
        path: '/a',
        agents: [
          { state: 'working', wait: { kind: 'input' } },
          { state: 'done', wait: null }
        ],
        linkedPR: null
      },
      { path: '/b', agents: [], linkedPR: { number: 7 }, bot: 'ops' }
    ])
    expect(projection.unmatched).toEqual([])
  })

  it('reports a field no row has with the keys that exist at that level', () => {
    const { rows: projected, unmatched } = projectRows(rows, 'path,agents.stat,pth,path.length')
    expect(projected).toEqual([
      { path: '/a', agents: [{}, {}] },
      { path: '/b', agents: [] }
    ])
    expect(unmatched).toEqual([
      { field: 'agents.stat', under: 'agents', available: ['prompt', 'state', 'wait'] },
      { field: 'pth', under: '', available: ['agents', 'bot', 'branch', 'linkedPR', 'path'] },
      { field: 'path.length', under: 'path', available: [] }
    ])
  })

  it('cannot call a nested key unknown when no row has anything at that level', () => {
    expect(projectRows([rows[1]], 'agents.stat').unmatched).toEqual([])
    expect(projectRows([], 'nope').unmatched).toEqual([])
  })

  it('refuses an empty selection and a malformed path', () => {
    expect(() => projectRows(rows, ' , ')).toThrow('--fields takes comma-separated field paths')
    expect(() => projectRows(rows, 'agents..state')).toThrow('is not a field path')
  })
})

describe('formatJsonLine', () => {
  it('drops null-valued keys but keeps null list items, empty lists and falsy values', () => {
    expect(
      formatJsonLine({ a: null, b: [null, { c: null, d: 0 }], e: [], f: false, g: '' }, true)
    ).toBe('{"b":[null,{"d":0}],"e":[],"f":false,"g":""}')
    expect(formatJsonLine({ a: null })).toBe('{"a":null}')
  })
})
