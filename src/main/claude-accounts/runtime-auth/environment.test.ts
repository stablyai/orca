import { describe, expect, it } from 'vitest'
import { applyClaudeEnvPatch } from './environment'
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

  it('keeps inherited auth when a gateway needs it', () => {
    const base = { ...shellAuth, ANTHROPIC_BASE_URL: 'https://gateway.example' }
    const env = applyClaudeEnvPatch({ ...base }, managed, { platform: 'linux' })
    expect(env).toEqual({ ...base, ...managed })
  })
})
