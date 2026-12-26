import { afterEach, describe, expect, it, vi } from 'vitest'
import { preparePaletteQuery } from '../../../../../../shared/palette-match/palette-query'
import { matchWorkspaceTabAgentSnippet } from './workspace-tab-agent-snippet-match'

afterEach(() => {
  vi.restoreAllMocks()
})

function agentText(text: string) {
  return [{ paneKey: 'pane', snippetCandidates: [text], textParts: [], lastActivityAt: 0 }]
}

describe('matchWorkspaceTabAgentSnippet', () => {
  it.each([
    ['xyz', 'I\u0307stanbul notes', 1, 0],
    ['testi', 'I\u0307stanbul notes', 0, 0],
    ['xyz ist', 'I\u0307stanbul notes', 1, 0],
    ['xyz ist', 'Istanbul notes', 1, 0],
    ['ist xyz', 'I\u0307stanbul notes', 1, 1],
    ['ist xyz', 'plain notes', 0, 1],
    ['notes xyz ist', 'I\u0307stanbul notes', 1, 0]
  ] as const)('avoids redundant searches for %s against %s', (raw, text, xyzSearches, dotScans) => {
    const query = preparePaletteQuery(raw)
    if (query.state !== 'ready') {
      throw new Error('expected a ready query')
    }
    const indexOfSpy = vi.spyOn(String.prototype, 'indexOf')
    const includesSpy = vi.spyOn(String.prototype, 'includes')
    const lowerSpy = vi.spyOn(String.prototype, 'toLowerCase')
    const normalizeSpy = vi.spyOn(String.prototype, 'normalize')

    const result = matchWorkspaceTabAgentSnippet(agentText(text), query)
    const lowerCalls = lowerSpy.mock.calls.length
    const searches = [...indexOfSpy.mock.calls, ...includesSpy.mock.calls].map(([term]) => term)

    expect(result).toBeNull()
    expect(searches.filter((term) => term === 'xyz')).toHaveLength(xyzSearches)
    expect(searches.filter((term) => term === '\u0307')).toHaveLength(dotScans)
    expect(lowerCalls).toBe(1)
    expect(normalizeSpy).not.toHaveBeenCalled()
  })

  it('keeps both ranges when only one token needs dotted-i folding', () => {
    const query = preparePaletteQuery('ist notes')
    if (query.state !== 'ready') {
      throw new Error('expected a ready query')
    }
    const text = 'I\u0307stanbul notes'
    expect(matchWorkspaceTabAgentSnippet(agentText(text), query)?.ranges).toEqual([
      { start: 0, end: 4 },
      { start: 10, end: 15 }
    ])
  })

  it.each([
    ['İst', 'İstanbul notes', { start: 0, end: 4 }],
    ['ist', 'İstanbul notes', { start: 0, end: 4 }],
    ['İ', 'İstanbul notes', { start: 0, end: 2 }],
    ['bİ', 'BİLGİ notes', { start: 0, end: 3 }],
    ['ki\u0307\u0301lo', 'žodis ki\u0307\u0301lo', { start: 7, end: 13 }]
  ])('matches %s against decomposed (NFD) %s through the whole grapheme', (raw, source, range) => {
    const query = preparePaletteQuery(raw)
    if (query.state !== 'ready') {
      throw new Error('expected a ready query')
    }
    const text = source.normalize('NFD')
    expect(matchWorkspaceTabAgentSnippet(agentText(text), query)).toMatchObject({
      text,
      ranges: [range]
    })
  })

  it.each([
    ['pomoz', 'pomo\u017c', { start: 0, end: 5 }],
    ['e', '\u0117jo', { start: 0, end: 1 }],
    ['ki', '\u017eodis ki\u0307\u0301lo', { start: 7, end: 9 }]
  ])(
    'keeps the plain range when %s stops before a mark that folding does not drop',
    (raw, source, range) => {
      const query = preparePaletteQuery(raw)
      if (query.state !== 'ready') {
        throw new Error('expected a ready query')
      }
      const text = source.normalize('NFD')
      expect(matchWorkspaceTabAgentSnippet(agentText(text), query)).toMatchObject({
        text,
        ranges: [range]
      })
    }
  )
})
