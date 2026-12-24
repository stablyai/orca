import { describe, expect, it, vi } from 'vitest'
import { localBundledSkillInput } from './bundled-skill-local-host'

vi.mock('../../preflight/installed-agent-detection', () => ({
  detectInstalledAgentsWithShellPathHydration: vi.fn(async () => ['codex', 'claude', 'aider'])
}))

function agentsFor(options: Partial<Parameters<typeof localBundledSkillInput>[0]>) {
  return localBundledSkillInput({
    userDataPath: '/data',
    destination: { scope: 'global', homeDirectory: '/home/u' },
    claudeConfigDirectory: '/home/u/.claude',
    selection: { names: ['orchestration'] },
    ...options
  }).then((input) => input.agents)
}

describe('localBundledSkillInput agents', () => {
  it('plans for the detected agents plus the included one, once each', async () => {
    await expect(agentsFor({})).resolves.toEqual(['codex', 'claude'])
    await expect(agentsFor({ includeAgent: 'claude' })).resolves.toEqual(['codex', 'claude'])
    await expect(agentsFor({ includeAgent: 'kiro' })).resolves.toEqual(['codex', 'claude', 'kiro'])
  })

  it('plans for only the named agents', async () => {
    await expect(agentsFor({ agents: ['claude'], includeAgent: 'kiro' })).resolves.toEqual([
      'claude'
    ])
  })
})
