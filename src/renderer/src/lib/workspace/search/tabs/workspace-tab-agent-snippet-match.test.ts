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
