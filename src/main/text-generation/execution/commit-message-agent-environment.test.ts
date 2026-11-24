import { expect, it } from 'vitest'
import { prepareLocalCommitMessageAgentEnv } from './commit-message-agent-environment'
import { CLAUDE_INJECTED_CONFIG_DIR_ENV } from '../../../shared/agent-accounts/claude/claude-profile-routing'

it('runs background Claude generation on the managed account, not a shell token', async () => {
  const managed = { CLAUDE_CONFIG_DIR: '/acct', [CLAUDE_INJECTED_CONFIG_DIR_ENV]: '/acct' }
  const result = await prepareLocalCommitMessageAgentEnv('claude', {
    resolveBaseEnvironment: async () => ({
      PATH: '/bin',
      ANTHROPIC_AUTH_TOKEN: 'shell-token',
      ANTHROPIC_API_KEY: 'shell-key'
    }),
    prepareForClaudeLaunch: async () => ({
      configDir: '/acct',
      envPatch: managed,
      provenance: 'profile:acct'
    })
  })
  expect(result).toEqual({ ok: true, env: { PATH: '/bin', ...managed } })
})
