import { expect, it } from 'vitest'
import { CLAUDE_INJECTED_CONFIG_DIR_ENV } from '../../../shared/agent-accounts/claude/claude-profile-routing'
import { applyClaudeEnvPatch } from './environment'

const ambient = (): Record<string, string> => ({
  PATH: '/bin',
  ANTHROPIC_API_KEY: 'sk',
  anthropic_base_url: 'https://gateway.example',
  CLAUDE_CODE_USE_BEDROCK: '1'
})

it('drops keys and gateways only for a saved account', () => {
  const home = '/profiles/a/home'
  expect(
    applyClaudeEnvPatch(
      ambient(),
      { CLAUDE_CONFIG_DIR: home, [CLAUDE_INJECTED_CONFIG_DIR_ENV]: home },
      { platform: 'win32' }
    )
  ).toEqual({ PATH: '/bin', CLAUDE_CONFIG_DIR: home, [CLAUDE_INJECTED_CONFIG_DIR_ENV]: home })
  expect(applyClaudeEnvPatch(ambient(), {}, { platform: 'win32' })).toEqual(ambient())
})
