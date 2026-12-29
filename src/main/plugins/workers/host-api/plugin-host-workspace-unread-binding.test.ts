import { describe, expect, it, vi } from 'vitest'
import type { PluginHostMethodContext } from './plugin-host-method-bind'
import { PLUGIN_WORKSPACE_ACTION_HANDLERS } from './plugin-host-workspace-method-bindings'

function makeContext(runtimeRpc: ReturnType<typeof vi.fn>): PluginHostMethodContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workspace.setUnread reads only runtimeRpc and the active scope.
  return {
    pluginId: 'local.test-views',
    surface: 'worker',
    services: { runtimeRpc },
    scope: { assertActive: () => {} }
  } as unknown as PluginHostMethodContext
}

describe('workspace.setUnread host binding', () => {
  it('marks a Git worktree unread via worktree.set without acknowledging attention', async () => {
    const runtimeRpc = vi.fn(async () => ({ worktree: { isUnread: true } }))
    const prepared = PLUGIN_WORKSPACE_ACTION_HANDLERS['workspace.setUnread'].prepare({
      workspaceId: 'identity:local::wt-1',
      unread: true
    })
    expect(prepared.ok).toBe(true)
    const result = await (prepared.ok ? prepared.execute(makeContext(runtimeRpc)) : null)

    expect(result).toEqual({ value: { unread: true } })
    expect(runtimeRpc).toHaveBeenCalledWith(
      'worktree.set',
      { worktree: 'identity:local::wt-1', isUnread: true },
      expect.any(Object)
    )
  })

  it('marks a Git worktree read and sends acknowledgeAttention: true', async () => {
    const runtimeRpc = vi.fn(async () => ({ worktree: { isUnread: false } }))
    const prepared = PLUGIN_WORKSPACE_ACTION_HANDLERS['workspace.setUnread'].prepare({
      workspaceId: 'wt-bare',
      unread: false
    })
    expect(prepared.ok).toBe(true)
    const result = await (prepared.ok ? prepared.execute(makeContext(runtimeRpc)) : null)

    expect(result).toEqual({ value: { unread: false } })
    expect(runtimeRpc).toHaveBeenCalledWith(
      'worktree.set',
      { worktree: 'id:wt-bare', isUnread: false, acknowledgeAttention: true },
      expect.any(Object)
    )
  })

  it('updates a folder workspace with requireUniqueId: true and rejects missing folders', async () => {
    const runtimeRpc = vi.fn(async () => ({ folderWorkspace: { isUnread: true } }))
    const prepared = PLUGIN_WORKSPACE_ACTION_HANDLERS['workspace.setUnread'].prepare({
      workspaceId: 'folder:folder-1',
      unread: true
    })
    expect(prepared.ok).toBe(true)
    const result = await (prepared.ok ? prepared.execute(makeContext(runtimeRpc)) : null)

    expect(result).toEqual({ value: { unread: true } })
    expect(runtimeRpc).toHaveBeenCalledWith(
      'folderWorkspace.update',
      {
        folderWorkspaceId: 'folder-1',
        requireUniqueId: true,
        updates: { isUnread: true }
      },
      expect.any(Object)
    )

    const missingRpc = vi.fn(async () => ({ folderWorkspace: null }))
    await expect(
      prepared.ok ? prepared.execute(makeContext(missingRpc)) : null
    ).rejects.toMatchObject({
      code: 'action_failed'
    })
  })

  it('rejects unknown params and non-boolean unread values', () => {
    expect(
      PLUGIN_WORKSPACE_ACTION_HANDLERS['workspace.setUnread'].prepare({
        workspaceId: 'wt-1',
        unread: true,
        extra: 1
      }).ok
    ).toBe(false)
    expect(
      PLUGIN_WORKSPACE_ACTION_HANDLERS['workspace.setUnread'].prepare({
        workspaceId: 'wt-1',
        unread: 'yes'
      }).ok
    ).toBe(false)
  })
})
