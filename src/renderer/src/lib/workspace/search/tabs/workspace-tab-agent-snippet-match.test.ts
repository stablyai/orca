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
  it.each(['İst', 'ist'])('matches %s against decomposed (NFD) Turkish İ agent text', (raw) => {
    const query = preparePaletteQuery(raw)
    if (query.state !== 'ready') {
      throw new Error('expected a ready query')
    }
    const text = 'İstanbul notes'.normalize('NFD')
    expect(matchWorkspaceTabAgentSnippet(agentText(text), query)).toMatchObject({
      text,
      ranges: [{ start: 0, end: 4 }]
    })
  })

  it.each([
    ['İ', 'İstanbul notes', 2],
    ['bİ', 'BİLGİ notes', 3]
  ])('highlights %s through the dot of decomposed (NFD) Turkish İ text', (raw, source, end) => {
    const query = preparePaletteQuery(raw)
    if (query.state !== 'ready') {
      throw new Error('expected a ready query')
    }
    expect(
      matchWorkspaceTabAgentSnippet(agentText(source.normalize('NFD')), query)?.ranges
    ).toEqual([{ start: 0, end }])
  })
})
