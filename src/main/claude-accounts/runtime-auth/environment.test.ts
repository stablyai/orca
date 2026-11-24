import { describe, expect, it } from 'vitest'
import { applyClaudeEnvPatch } from './environment'
import { prepareLocalCommitMessageAgentEnv } from '../../text-generation/execution/commit-message-agent-environment'
import { CLAUDE_INJECTED_CONFIG_DIR_ENV } from '../../../shared/agent-accounts/claude/claude-profile-routing'

const managed = { CLAUDE_CONFIG_DIR: '/acct', [CLAUDE_INJECTED_CONFIG_DIR_ENV]: '/acct' }
const shellAuth = {
  PATH: '/bin',
  ANTHROPIC_AUTH_TOKEN: 'shell-token',
  ANTHROPIC_API_KEY: 'shell-key',
  CLAUDE_CODE_OAUTH_TOKEN: 'shell-oauth'
}

describe('applyClaudeEnvPatch auth precedence', () => {
  it('drops inherited auth for a managed account but keeps the user Orca agent env', () => {
    const env = applyClaudeEnvPatch(
      { ...shellAuth, ANTHROPIC_API_KEY: 'configured-key' },
      managed,
      { explicitEnv: { ANTHROPIC_API_KEY: 'configured-key' }, platform: 'linux' }
    )
    expect(env).toEqual({ PATH: '/bin', ANTHROPIC_API_KEY: 'configured-key', ...managed })
  })

  it('drops differently cased inherited auth on Windows', () => {
    const env = applyClaudeEnvPatch({ Path: 'C:\\bin', anthropic_auth_token: 'x' }, managed, {
      platform: 'win32'
    })
    expect(env).toEqual({ Path: 'C:\\bin', ...managed })
  })

  it.each([
    ['ANTHROPIC_BASE_URL', 'https://gateway.example'],
    ['CLAUDE_CODE_USE_BEDROCK', '1'],
    ['CLAUDE_CODE_USE_VERTEX', '1']
  ])('keeps inherited auth when %s routes Claude elsewhere', (key, value) => {
    const env = applyClaudeEnvPatch({ ...shellAuth, [key]: value }, managed, { platform: 'linux' })
    expect(env).toEqual({ ...shellAuth, [key]: value, ...managed })
  })

  it('keeps inherited auth on System default', () => {
    const env = applyClaudeEnvPatch({ ...shellAuth }, {}, { platform: 'linux' })
    expect(env).toEqual(shellAuth)
  })
})

describe('prepareLocalCommitMessageAgentEnv', () => {
  it('runs background Claude generation on the managed account, not a shell token', async () => {
    const result = await prepareLocalCommitMessageAgentEnv('claude', {
      resolveBaseEnvironment: async () => ({ ...shellAuth }),
      prepareForClaudeLaunch: async () => ({
        configDir: '/acct',
        envPatch: managed,
        provenance: 'profile:acct'
      })
    })
    expect(result).toEqual({ ok: true, env: { PATH: '/bin', ...managed } })
  })
})
