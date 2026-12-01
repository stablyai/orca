import { describe, expect, it } from 'vitest'
import { preparePaletteQuery } from '../../../../../../shared/palette-match/palette-query'
import { matchWorkspaceTabAgentSnippet } from './workspace-tab-agent-snippet-match'

function agentText(text: string) {
  return [{ paneKey: 'pane', snippetCandidates: [text], textParts: [], lastActivityAt: 0 }]
}

describe('matchWorkspaceTabAgentSnippet', () => {
  it('keeps the plain match on decomposed accented text', () => {
    const query = preparePaletteQuery('cafe')
    if (query.state !== 'ready') {
      throw new Error('expected a ready query')
    }
    expect(
      matchWorkspaceTabAgentSnippet(agentText('Café notes'.normalize('NFD')), query)
    ).toMatchObject({
      ranges: [{ start: 0, end: 4 }]
    })
  })

  it('matches decomposed (NFD) agent text against the composed query', () => {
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

  it('skips composed text whose tokens miss without folding', () => {
    const query = preparePaletteQuery('회의록')
    if (query.state !== 'ready') {
      throw new Error('expected a ready query')
    }
    expect(
      matchWorkspaceTabAgentSnippet(agentText('보고서 정리'.normalize('NFD')), query)
    ).toBeNull()
  })
})
