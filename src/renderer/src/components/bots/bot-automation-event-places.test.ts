import { describe, expect, it } from 'vitest'

import { placesPhrase } from './bot-automation-event-places'

// A rule as a bot automation saves it. The place refs are the only input these cases vary.
const rule = (overrides: {
  source: 'github' | 'slack' | 'linear'
  in?: string[]
  names?: Record<string, string>
}) =>
  ({
    source: overrides.source,
    ...(overrides.in ? { in: overrides.in } : {}),
    ...(overrides.names ? { names: overrides.names } : {})
  }) as Parameters<typeof placesPhrase>[0]

describe('placesPhrase', () => {
  it('names a whole GitHub organization by its saved name', () => {
    expect(
      placesPhrase(
        rule({
          source: 'github',
          in: ['github:111111111:workspace'],
          names: { 'github:111111111:workspace': 'OrgA' }
        })
      )
    ).toBe('in OrgA')
  })

  it('counts unnamed whole GitHub organizations as organizations, not repositories', () => {
    expect(
      placesPhrase(
        rule({ source: 'github', in: ['github:111111111:workspace', 'github:222222222:workspace'] })
      )
    ).toBe('in 2 GitHub organizations')
  })

  it('says one unnamed whole GitHub organization in the singular', () => {
    expect(placesPhrase(rule({ source: 'github', in: ['github:111111111:workspace'] }))).toBe(
      'in a GitHub organization'
    )
  })

  it('keeps repository refs as repositories when the rule also listens in a whole organization', () => {
    expect(
      placesPhrase(
        rule({
          source: 'github',
          in: ['github:111111111:workspace', 'github:42:777'],
          names: { 'github:42:777': 'acme/web' }
        })
      )
    ).toBe('in acme/web and 1 more')
  })

  it('counts a Linear whole workspace as a Linear workspace, not a Linear team', () => {
    expect(
      placesPhrase(
        rule({ source: 'linear', in: ['linear:org-1:workspace', 'linear:org-2:workspace'] })
      )
    ).toBe('in 2 Linear workspaces')
  })

  it('counts a Slack whole workspace as a Slack workspace, not a Slack channel', () => {
    expect(placesPhrase(rule({ source: 'slack', in: ['slack:T1:workspace'] }))).toBe(
      'in a Slack workspace'
    )
  })

  it('still counts unnamed repositories as repositories', () => {
    expect(placesPhrase(rule({ source: 'github', in: ['github:42:777'] }))).toBe('in a repository')
  })
})
