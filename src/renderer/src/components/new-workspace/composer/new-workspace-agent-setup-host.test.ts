import { describe, expect, it } from 'vitest'
import { WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { AGENT_LAUNCH_RUNTIME_CAPABILITY } from '../../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import { newWorkspaceAgentSetupHost } from './new-workspace-agent-setup-host'

describe('newWorkspaceAgentSetupHost', () => {
  it('allows local hosts regardless of capabilities or folder-group target', () => {
    expect(newWorkspaceAgentSetupHost('local', null, false)).toBe(true)
    expect(newWorkspaceAgentSetupHost('local', [], true)).toBe(true)
  })

  it('allows paired runtime hosts only for repo targets advertising worktree create agent options', () => {
    expect(
      newWorkspaceAgentSetupHost('runtime:env-1', [
        WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY
      ])
    ).toBe(true)
    expect(
      newWorkspaceAgentSetupHost('runtime:wsl:ubuntu', [
        WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY
      ])
    ).toBe(true)
    // Pre-v1 paired hosts with only agent.launch.v2 must stay agent-only to keep host-planned launches.
    expect(newWorkspaceAgentSetupHost('runtime:env-1', [AGENT_LAUNCH_RUNTIME_CAPABILITY])).toBe(
      false
    )
    expect(newWorkspaceAgentSetupHost('runtime:env-1', null)).toBe(false)
    expect(
      newWorkspaceAgentSetupHost(
        'runtime:env-1',
        [WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY],
        true
      )
    ).toBe(false)
  })

  it('rejects unresolved-owner sentinels, SSH hosts, and missing host ids', () => {
    expect(
      newWorkspaceAgentSetupHost('runtime:unresolved-owner', [
        WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY
      ])
    ).toBe(false)
    expect(
      newWorkspaceAgentSetupHost('ssh:conn-1', [WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY])
    ).toBe(false)
    expect(
      newWorkspaceAgentSetupHost(undefined, [WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY])
    ).toBe(false)
  })
})
