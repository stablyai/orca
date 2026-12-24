import { describe, expect, it } from 'vitest'
import { AGENT_CLI_UPDATE_AGENTS } from './agent-cli-update'
import { AGENT_CLI_RELEASE_NOTES_URLS, agentCliReleaseNotesUrl } from './agent-cli-release-notes'

describe('agentCliReleaseNotesUrl', () => {
  it('maps every updatable agent CLI to a valid https release notes URL without whitespace', () => {
    expect(Object.keys(AGENT_CLI_RELEASE_NOTES_URLS).sort()).toEqual(
      [...AGENT_CLI_UPDATE_AGENTS].sort()
    )

    for (const agent of AGENT_CLI_UPDATE_AGENTS) {
      const url = agentCliReleaseNotesUrl(agent)
      expect(url).toBe(AGENT_CLI_RELEASE_NOTES_URLS[agent])
      expect(url).not.toMatch(/\s/)
      const parsed = new URL(url)
      expect(parsed.protocol).toBe('https:')
      expect(parsed.hostname.length).toBeGreaterThan(0)
    }
  })
})
