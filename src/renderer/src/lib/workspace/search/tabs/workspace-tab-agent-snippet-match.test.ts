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
  it('keeps matching decomposed (NFD) agent text against a decomposed query', () => {
    const query = preparePaletteQuery('회의'.normalize('NFD'))
    if (query.state !== 'ready') {
      throw new Error('expected a ready query')
    }
    expect(
      matchWorkspaceTabAgentSnippet(agentText('회의록 정리'.normalize('NFD')), query)
    ).toMatchObject({
      ranges: [{ start: 0, end: 4 }]
    })
  })

  it('maps folded ranges back onto mixed text with a decomposed (NFD) part', () => {
    const query = preparePaletteQuery('회의록')
    if (query.state !== 'ready') {
      throw new Error('expected a ready query')
    }
    const text = `Re: ${'회의록'.normalize('NFD')} 정리`
    expect(matchWorkspaceTabAgentSnippet(agentText(text), query)).toMatchObject({
      text,
      ranges: [{ start: 4, end: 11 }]
    })
  })

  it('normalizes duplicated snippetCandidates/textParts strings only once on non-ASCII misses', () => {
    const query = preparePaletteQuery('존재하지않음')
    if (query.state !== 'ready') {
      throw new Error('expected a ready query')
    }
    const prompt = '회의록 정리'.normalize('NFD')
    const title = '기획 문서'.normalize('NFD')
    const normalizeSpy = vi.spyOn(String.prototype, 'normalize')
    const metadata = [
      {
        paneKey: 'pane-1',
        snippetCandidates: [prompt, title],
        textParts: [prompt, title, 'claude', 'idle'],
        lastActivityAt: 0
      }
    ]

    expect(matchWorkspaceTabAgentSnippet(metadata, query)).toBeNull()
    expect(normalizeSpy).toHaveBeenCalledTimes(2)
  })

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
