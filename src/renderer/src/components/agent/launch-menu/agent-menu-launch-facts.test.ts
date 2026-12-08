import { describe, expect, it } from 'vitest'
import { agentMenuContextKeys, type AgentMenuLaunchFacts } from './agent-menu-launch-facts'

const baseWorkspace = {
  kind: 'git-worktree' as const,
  repoId: 'repo-1',
  executionHostId: 'runtime:env-1'
}

const baseFacts: AgentMenuLaunchFacts = {
  executionHostId: 'runtime:env-1',
  runtimeId: 'rt-1',
  hostPlatform: 'linux',
  pairingRevision: 3,
  contact: '1:1:false',
  checking: false,
  hostOnline: true,
  capabilities: 'worktree-create-agent-options'
}

describe('agentMenuContextKeys', () => {
  it('keeps contextKey stable across reconnect/checking/online transitions while acquisitionKey tracks contact and checking', () => {
    const initial = agentMenuContextKeys(baseWorkspace, '/repo', baseFacts)
    const reconnected = agentMenuContextKeys(baseWorkspace, '/repo', {
      ...baseFacts,
      contact: '2:4:false'
    })
    const checking = agentMenuContextKeys(baseWorkspace, '/repo', {
      ...baseFacts,
      checking: true
    })
    const offline = agentMenuContextKeys(baseWorkspace, '/repo', {
      ...baseFacts,
      hostOnline: false
    })

    expect(reconnected.contextKey).toBe(initial.contextKey)
    expect(checking.contextKey).toBe(initial.contextKey)
    expect(offline.contextKey).toBe(initial.contextKey)

    expect(reconnected.acquisitionKey).not.toBe(initial.acquisitionKey)
    expect(checking.acquisitionKey).not.toBe(initial.acquisitionKey)
    expect(offline.acquisitionKey).toBe(initial.acquisitionKey)
  })

  it('invalidates contextKey when host, runtime, pairing, or capabilities change', () => {
    const initial = agentMenuContextKeys(baseWorkspace, '/repo', baseFacts)

    expect(
      agentMenuContextKeys(baseWorkspace, '/repo', {
        ...baseFacts,
        executionHostId: 'runtime:env-2'
      }).contextKey
    ).not.toBe(initial.contextKey)

    expect(
      agentMenuContextKeys(baseWorkspace, '/repo', {
        ...baseFacts,
        runtimeId: 'rt-2'
      }).contextKey
    ).not.toBe(initial.contextKey)

    expect(
      agentMenuContextKeys(baseWorkspace, '/repo', {
        ...baseFacts,
        pairingRevision: 4
      }).contextKey
    ).not.toBe(initial.contextKey)

    expect(
      agentMenuContextKeys(baseWorkspace, '/repo', {
        ...baseFacts,
        capabilities: ''
      }).contextKey
    ).not.toBe(initial.contextKey)
  })
})
