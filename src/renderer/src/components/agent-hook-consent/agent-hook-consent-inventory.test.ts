import { expect, it } from 'vitest'
import { readWslDetectedAgents } from './agent-hook-consent-inventory'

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
