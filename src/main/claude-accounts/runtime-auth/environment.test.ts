import { describe, expect, it } from 'vitest'
import { applyClaudeEnvPatch } from './environment'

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
