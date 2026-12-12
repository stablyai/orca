import { describe, expect, it } from 'vitest'
import { resolveBareAgentLaunchCommand } from './runtime-agent-launch-resolution'

const settings = { agentCmdOverrides: {}, disabledTuiAgents: null }

describe('resolveBareAgentLaunchCommand', () => {
  it('recognizes both Linux CLI names for Agent Teams', () => {
    expect(
      resolveBareAgentLaunchCommand({
        command: 'orca claude-teams',
        settings,
        platform: 'linux',
        isRemote: false
      })
    ).toBe('claude-agent-teams')
    expect(
      resolveBareAgentLaunchCommand({
        command: 'orca-ide claude-teams',
        settings,
        platform: 'linux',
        isRemote: false
      })
    ).toBe('claude-agent-teams')
  })

  it('does not accept the Linux desktop executable name on Windows', () => {
    expect(
      resolveBareAgentLaunchCommand({
        command: 'orca.cmd claude-teams',
        settings,
        platform: 'win32',
        isRemote: false
      })
    ).toBe('claude-agent-teams')
    expect(
      resolveBareAgentLaunchCommand({
        command: 'orca-ide claude-teams',
        settings,
        platform: 'win32',
        isRemote: false
      })
    ).toBeNull()
  })
})
