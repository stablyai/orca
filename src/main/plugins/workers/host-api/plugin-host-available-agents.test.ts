import { describe, expect, it } from 'vitest'
import { availableWorkspaceAgents } from './plugin-host-available-agents'
import type { PluginRuntimeRpc } from './plugin-host-runtime-call'

describe('available workspace agents', () => {
  it('reads the inventory on the checkout host and excludes disabled or unknown agents', async () => {
    const reads: unknown[] = []
    const runtimeRpc: PluginRuntimeRpc = async (method, params) => {
      if (method === 'worktree.show') {
        return {
          worktree: {
            id: 'repo::/workspace',
            hostId: 'ssh:devbox',
            identity: { key: 'wt2:ssh%3Adevbox:checkout', executionHostId: 'ssh:devbox' }
          }
        }
      }
      if (method === 'preflight.installedAgents') {
        reads.push(params)
        return {
          agents: ['codex', 'gemini', 'claude', 'codex', 'unregistered-command'],
          settings: { disabledTuiAgents: ['gemini'] }
        }
      }
      throw new Error(`Unexpected method ${method}`)
    }
    await expect(
      availableWorkspaceAgents({ runtimeRpc }, 'identity:wt2:ssh%3Adevbox:checkout')
    ).resolves.toEqual({
      agents: [
        { id: 'codex', label: 'Codex' },
        { id: 'claude', label: 'Claude' }
      ]
    })
    expect(reads).toEqual([{ worktreeId: 'repo::/workspace', worktreeHostId: 'ssh:devbox' }])
  })

  it("leaves a folder's host to the runtime's own rule", async () => {
    const reads: unknown[] = []
    const runtimeRpc: PluginRuntimeRpc = async (method, params) => {
      if (method === 'preflight.installedAgents') {
        reads.push(params)
        return { agents: ['codex'], settings: { disabledTuiAgents: [] } }
      }
      throw new Error(`Unexpected method ${method}`)
    }
    await expect(availableWorkspaceAgents({ runtimeRpc }, 'folder:notes')).resolves.toEqual({
      agents: [{ id: 'codex', label: 'Codex' }]
    })
    expect(reads).toEqual([{ worktreeId: 'folder:notes' }])
  })

  it('refuses a replaced checkout before reading another host', async () => {
    const runtimeRpc: PluginRuntimeRpc = async (method) => {
      if (method === 'worktree.show') {
        return {
          worktree: {
            id: 'repo::/workspace',
            hostId: 'local',
            identity: { key: 'wt2:local:replacement', executionHostId: 'local' }
          }
        }
      }
      throw new Error('Unexpected detection on an unverified host')
    }
    await expect(
      availableWorkspaceAgents({ runtimeRpc }, 'identity:wt2:local:original')
    ).rejects.toThrow('execution host changed')
  })
})
