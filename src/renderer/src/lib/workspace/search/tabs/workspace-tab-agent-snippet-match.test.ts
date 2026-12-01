import { describe, expect, it } from 'vitest'
import { preparePaletteQuery } from '../../../../../../shared/palette-match/palette-query'
import { matchWorkspaceTabAgentSnippet } from './workspace-tab-agent-snippet-match'

describe('matchWorkspaceTabAgentSnippet', () => {
  it('matches decomposed (NFD) agent text against the composed query', () => {
    const query = preparePaletteQuery('회의'.normalize('NFD'))
    if (query.state !== 'ready') {
      throw new Error('expected a ready query')
    }
    const metadata = [
      {
        paneKey: 'pane',
        snippetCandidates: ['회의록 정리'.normalize('NFD')],
        textParts: [],
        lastActivityAt: 0
      }
    ]
    expect(matchWorkspaceTabAgentSnippet(metadata, query)).toMatchObject({
      ranges: [{ start: 0, end: 4 }]
    })
  })
})
