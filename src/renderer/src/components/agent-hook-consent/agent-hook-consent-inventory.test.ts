import { expect, it } from 'vitest'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isWslHookRemovalUnavailable, readWslDetectedAgents } from './agent-hook-consent-inventory'

it('keeps guest hook ownership visible for agents also installed on Windows', () => {
  expect([
    ...readWslDetectedAgents({
      localDetectedAgentIdsByContext: {
        host: ['claude', 'copilot'],
        'wsl:Ubuntu': ['claude'],
        'project-id:wsl:Debian': ['codex'],
        'wsl:Stopped': null,
        'project-id:repair:wsl-distro-required:default': ['amp']
      }
    })
  ]).toEqual(['claude', 'codex'])
})

it('blocks removal with a configured WSL default before and after an empty guest refresh', () => {
  const host: TuiAgent[] = ['claude']
  const runtime = { kind: 'wsl', distro: 'Ubuntu' } as const
  const opened = { localDetectedAgentIdsByContext: { host } }
  const refreshed = { localDetectedAgentIdsByContext: { host, 'project-id:wsl:Ubuntu': [] } }
  expect(isWslHookRemovalUnavailable(opened, 'claude', runtime)).toBe(true)
  expect(isWslHookRemovalUnavailable(refreshed, 'claude', runtime)).toBe(true)
  expect(isWslHookRemovalUnavailable(refreshed, 'claude', { kind: 'windows-host' })).toBe(false)
})
