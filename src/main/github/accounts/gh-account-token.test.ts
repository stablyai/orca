import { describe, expect, it } from 'vitest'
import { buildBoundGhChildEnv, stripAmbientGhTokenEnv } from './gh-account-token'

describe('gh-account-token ambient env isolation', () => {
  it('strips Windows case-variant ambient GitHub tokens, host, and repo variables', () => {
    const cleaned = stripAmbientGhTokenEnv({
      gh_token: 'ambient-gh',
      GitHub_Token: 'ambient-github',
      gh_enterprise_token: 'ambient-ghes',
      Github_Enterprise_Token: 'ambient-ghes-alt',
      Gh_Host: 'other.example.com',
      gh_repo: 'other/repo',
      PATH: '/usr/bin'
    })

    expect(cleaned).toEqual({ PATH: '/usr/bin' })
  })

  it('builds a bound child env without leaking case-variant ambient vars or duplicating GH_PROMPT_DISABLED', () => {
    const env = buildBoundGhChildEnv({
      baseEnv: {
        gh_token: 'ambient-gh',
        Gh_Host: 'wrong.example.com',
        gh_prompt_disabled: '0',
        KEEP_ME: 'yes'
      },
      binding: { host: 'ghe.example.com', user: 'octocat' },
      token: 'bound-ghes-token'
    })

    expect(env).toEqual({
      KEEP_ME: 'yes',
      GH_PROMPT_DISABLED: '0',
      GH_ENTERPRISE_TOKEN: 'bound-ghes-token'
    })
  })
})
