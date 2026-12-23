import { describe, expect, it } from 'vitest'
import { applyClaudeEnvPatch, applyClaudeLaunchPreparation } from './environment'

describe('applyClaudeEnvPatch', () => {
  it('replaces case-variant Windows CLAUDE_CONFIG_DIR and strips case-variant auth env vars', () => {
    expect(
      applyClaudeEnvPatch(
        {
          claude_config_dir: 'C:\\old',
          anthropic_api_key: 'sk-old',
          anthropic_custom_headers: 'Authorization: Bearer secret',
          PATH: 'C:\\Windows'
        },
        { CLAUDE_CONFIG_DIR: 'C:\\new' },
        { stripAuthEnv: true, platform: 'win32' }
      )
    ).toEqual({ CLAUDE_CONFIG_DIR: 'C:\\new', PATH: 'C:\\Windows' })
  })
})

describe('applyClaudeLaunchPreparation', () => {
  const ambientAuth = {
    CLAUDE_CODE_OAUTH_TOKEN: 'account-a-token',
    ANTHROPIC_API_KEY: 'sk-gateway',
    ANTHROPIC_AUTH_TOKEN: 'gateway-token',
    ANTHROPIC_BASE_URL: 'https://gateway.example',
    ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer gateway',
    CLAUDE_CODE_USE_BEDROCK: '1',
    AWS_BEARER_TOKEN_BEDROCK: 'bedrock-token'
  }

  const tokenKeys: [NodeJS.Platform, string][] = [
    ['darwin', 'CLAUDE_CODE_OAUTH_TOKEN'],
    ['win32', 'claude_code_oauth_token']
  ]

  it.each(tokenKeys)(
    'drops only the OAuth token for a saved account on %s',
    (platform, tokenKey) => {
      const { CLAUDE_CODE_OAUTH_TOKEN: token, ...kept } = ambientAuth
      const env = { ...kept, [tokenKey]: token }
      const dropped = applyClaudeLaunchPreparation(
        env,
        { provenance: 'profile:b', envPatch: { CLAUDE_CONFIG_DIR: '/homes/b' } },
        platform
      )
      expect(dropped).toEqual([tokenKey])
      expect(env).toEqual({ ...kept, CLAUDE_CONFIG_DIR: '/homes/b' })
    }
  )

  it('keeps every ambient credential on the system-default route', () => {
    const env = { ...ambientAuth }
    expect(
      applyClaudeLaunchPreparation(env, { provenance: 'system', envPatch: {} }, 'darwin')
    ).toEqual([])
    expect(env).toEqual(ambientAuth)
  })
})
