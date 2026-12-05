import { describe, expect, it } from 'vitest'
import { placesPhrase } from './bot-automation-event-places'

describe('placesPhrase', () => {
  it('words unnamed workspace refs as whole workspaces, not repos, channels or teams', () => {
    expect(
      placesPhrase({ source: 'github', in: ['github:111:workspace', 'github:222:workspace'] })
    ).toBe('in 2 GitHub accounts')
    expect(placesPhrase({ source: 'linear', in: ['linear:org-1:workspace'] })).toBe(
      'in a Linear workspace'
    )
    expect(placesPhrase({ source: 'slack', in: ['slack:T1:workspace', 'slack:T1:C1'] })).toBe(
      'in a Slack channel and a Slack workspace'
    )
  })

  it('still words unnamed repo refs as repositories', () => {
    expect(placesPhrase({ source: 'github', in: ['github:111:1', 'github:111:2'] })).toBe(
      'in 2 repositories'
    )
  })

  it('names a workspace saved with its name and counts the rest', () => {
    expect(
      placesPhrase({
        source: 'github',
        in: ['github:111:repo-1', 'github:111:workspace'],
        names: { 'github:111:workspace': 'stablyai' }
      })
    ).toBe('in stablyai and 1 more')
  })
})
