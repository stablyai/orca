import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { agentMcpConfigLocations } from './agent-mcp-config-locations'

describe('agentMcpConfigLocations (gemini)', () => {
  it('uses an absolute GEMINI_CLI_HOME for Gemini user settings.json', async () => {
    const locations = await agentMcpConfigLocations('gemini', {
      homeDir: '/home/alice',
      env: { GEMINI_CLI_HOME: '/srv/gemini-profile' },
      platform: 'linux'
    })

    expect(locations).toEqual([
      {
        agent: 'gemini',
        path: join('/srv/gemini-profile', '.gemini', 'settings.json'),
        format: 'json',
        scope: 'user'
      }
    ])
  })

  it('falls back to homeDir/.gemini/settings.json when GEMINI_CLI_HOME is unset or relative', async () => {
    const unset = await agentMcpConfigLocations('gemini', {
      homeDir: '/home/alice',
      env: {},
      platform: 'linux'
    })
    const relative = await agentMcpConfigLocations('gemini', {
      homeDir: '/home/alice',
      env: { GEMINI_CLI_HOME: 'relative/gemini' },
      platform: 'linux'
    })

    const expected = [
      {
        agent: 'gemini',
        path: join('/home/alice', '.gemini', 'settings.json'),
        format: 'json',
        scope: 'user'
      }
    ]
    expect(unset).toEqual(expected)
    expect(relative).toEqual(expected)
  })
})
