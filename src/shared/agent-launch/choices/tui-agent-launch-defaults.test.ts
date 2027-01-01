import { describe, expect, it } from 'vitest'
import { resolveTuiAgentLaunchArgs, resolveTuiAgentLaunchEnv } from './tui-agent-launch-defaults'

describe('launch permission of settings that name none', () => {
  it.each([null, undefined, {}, { agentPermissionOverrides: {} }])(
    'grants no bypass from settings that were not read: %j',
    (unread) => {
      expect(resolveTuiAgentLaunchArgs('claude', unread)).toBe('')
      expect(resolveTuiAgentLaunchEnv('goose', unread, 'linux')).toEqual({})
    }
  )

  it('keeps the bypass an older host itself uses for an agent its saved settings leave out', () => {
    const saved = { agentDefaultArgs: {}, agentDefaultEnv: {} }
    expect(resolveTuiAgentLaunchArgs('claude', saved)).toBe('--dangerously-skip-permissions')
    expect(resolveTuiAgentLaunchEnv('goose', saved, 'linux')).toEqual({ GOOSE_MODE: 'auto' })
  })
})
