import { expect, it } from 'vitest'
import { CLAUDE_INJECTED_CONFIG_DIR_ENV } from '../../../shared/agent-accounts/claude/claude-profile-routing'
import { buildClaudeChildProcessEnv } from '../../claude/child-process/claude-child-process-environment'
import { applyClaudeEnvPatch } from './environment'

const ambient = (): Record<string, string> => ({
  PATH: '/bin',
  ANTHROPIC_API_KEY: 'sk',
  anthropic_base_url: 'https://gateway.example',
  ANTHROPIC_CUSTOM_HEADERS: 'X-Api-Key: gateway-secret',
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

it('keeps a saved account’s launch env from reintroducing a gateway or its auth header', () => {
  const home = '/profiles/a/home'
  const env = buildClaudeChildProcessEnv(
    { ...ambient(), [CLAUDE_INJECTED_CONFIG_DIR_ENV]: home },
    { inheritedEnv: {}, platform: 'win32' }
  )
  expect(env).toEqual({ PATH: '/bin', [CLAUDE_INJECTED_CONFIG_DIR_ENV]: home })
})
