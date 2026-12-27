import { describe, expect, it, vi } from 'vitest'
import type { OwnAgentCli } from './agent-cli-own-install'

const mocks = vi.hoisted(() => ({
  latestAgentCliRelease: vi.fn(),
  npmReleaseNodeRange: vi.fn(),
  cliNodeSatisfies: vi.fn(),
  agentCliUpdaterLaunch: vi.fn()
}))

vi.mock('./agent-cli-latest-release', () => ({
  latestAgentCliRelease: mocks.latestAgentCliRelease,
  npmReleaseNodeRange: mocks.npmReleaseNodeRange
}))

vi.mock('./agent-cli-node-engine', () => ({
  cliNodeSatisfies: mocks.cliNodeSatisfies
}))

vi.mock('./agent-cli-updater-environment', () => ({
  agentCliUpdaterLaunch: mocks.agentCliUpdaterLaunch
}))

import { latestReleaseFor } from './agent-cli-update-plan'

function npmClaudeCli(): OwnAgentCli {
  return {
    command: 'claude',
    program: '/usr/local/bin/claude',
    realPath: '/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js',
    env: {},
    version: { prefixArgs: [], env: {} }
  }
}

describe('latestReleaseFor', () => {
  it('filters out claude-npm releases whose engines.node is unsupported by the install Node', async () => {
    mocks.agentCliUpdaterLaunch.mockResolvedValue({})
    mocks.latestAgentCliRelease.mockResolvedValue('2.5.0')
    mocks.npmReleaseNodeRange.mockReturnValue('>=22')
    mocks.cliNodeSatisfies.mockResolvedValue(false)

    await expect(latestReleaseFor('claude', npmClaudeCli(), '2.0.0')).resolves.toBeNull()
    expect(mocks.npmReleaseNodeRange).toHaveBeenCalledWith('@anthropic-ai/claude-code', '2.5.0')
    expect(mocks.cliNodeSatisfies).toHaveBeenCalledWith(npmClaudeCli(), '>=22')
  })

  it('offers claude-npm releases when the install Node satisfies engines.node', async () => {
    mocks.agentCliUpdaterLaunch.mockResolvedValue({})
    mocks.latestAgentCliRelease.mockResolvedValue('2.5.0')
    mocks.npmReleaseNodeRange.mockReturnValue('>=18')
    mocks.cliNodeSatisfies.mockResolvedValue(true)

    await expect(latestReleaseFor('claude', npmClaudeCli(), '2.0.0')).resolves.toBe('2.5.0')
    expect(mocks.npmReleaseNodeRange).toHaveBeenCalledWith('@anthropic-ai/claude-code', '2.5.0')
  })
})
