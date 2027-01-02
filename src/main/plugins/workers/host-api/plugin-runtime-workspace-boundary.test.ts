import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { executePluginHostCall } from './plugin-host-methods'
import { bindPluginHostServices } from './plugin-host-service-bindings'
import type { PluginHostRendererActions } from '../../view/plugin-host-renderer-actions'
import {
  parsePluginRuntimeWorkspaceId,
  pluginRuntimeWorkspaceId
} from './plugin-runtime-workspace-id'

// The same repoId::path on this machine and on two paired servers.
const WORKTREE = 'repo1::/home/me/app'
const ON_A = 'runtime:env-a|repo1::/home/me/app'
const ON_B = 'runtime:team%20box%2F2|repo1::/home/me/app'

function harness() {
  const runtimeCalls: { method: string; params: unknown }[] = []
  const opened: string[] = []
  const renderer: PluginHostRendererActions = {
    openWslHostWorkspace: async () => {
      throw new Error('unexpected WSL open')
    },
    openFile: async () => {},
    runAction: async () => {},
    openFolderWorkspace: async (folderWorkspaceId) => {
      opened.push(`folder ${folderWorkspaceId}`)
    },
    openRuntimeWorktree: async (worktreeId, executionHostId) => {
      opened.push(`${executionHostId} ${worktreeId}`)
    }
  }
  const services = bindPluginHostServices({
    pluginsDataDir: mkdtempSync(join(tmpdir(), 'plugin-runtime-boundary-')),
    renderer,
    pairedRuntimes: {
      list: async () =>
        ['env-a', 'team box/2'].map((environmentId) => ({ environmentId, offline: false })),
      call: async () => {
        throw new Error('unexpected server read')
      }
    },
    delegate: {
      resolveActiveWorktreeContext: async () => null,
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: true }),
      dispatchPluginNotification: async () => ({ delivered: true }),
      callRuntime: async (method, params) => {
        runtimeCalls.push({ method, params })
        return {}
      }
    }
  })
  const call = (method: string, params: unknown) =>
    executePluginHostCall({
      pluginId: 'acme.demo',
      method,
      params,
      surface: 'worker',
      grantedCapabilities: [
        'workspace:read',
        'workspace:write',
        'terminal:send',
        'agent:launch',
        'agent:read'
      ],
      services,
      audit: { record: async () => {} }
    })
  return { call, runtimeCalls, opened }
}

describe('paired-server workspace ids', () => {
  it('name exactly one host, and never parse from a local, identity or folder id', () => {
    expect(pluginRuntimeWorkspaceId('env-a', WORKTREE)).toBe(ON_A)
    expect(pluginRuntimeWorkspaceId('team box/2', WORKTREE)).toBe(ON_B)
    expect(parsePluginRuntimeWorkspaceId(ON_A)).toEqual({
      hostId: 'runtime:env-a',
      worktreeId: WORKTREE
    })
    expect(parsePluginRuntimeWorkspaceId('runtime:env-a|folder:f1')).toEqual({
      hostId: 'runtime:env-a',
      worktreeId: 'folder:f1'
    })
    for (const notRuntime of [
      WORKTREE,
      'identity:k1',
      'folder:f1',
      'local|repo1::/home/me/app',
      'ssh:box|repo1::/home/me/app',
      'runtime:env-a|',
      ' runtime:env-a|repo1::/home/me/app',
      'runtime:wsl:x|repo1::/a'
    ]) {
      expect(parsePluginRuntimeWorkspaceId(notRuntime)).toBeNull()
    }
  })

  it('workspace.open reaches only the named host, and local or folder ids keep their own path', async () => {
    const { call, runtimeCalls, opened } = harness()

    await expect(
      call('workspace.open', { workspaceId: 'runtime:wsl%3AUbuntu|repo::/home/me/app' })
    ).resolves.toMatchObject({ ok: false, code: 'action_failed' })
    await expect(call('workspace.open', { workspaceId: ON_A })).resolves.toMatchObject({ ok: true })
    await expect(call('workspace.open', { workspaceId: ON_B })).resolves.toMatchObject({ ok: true })
    await expect(call('workspace.open', { workspaceId: 'folder:f1' })).resolves.toMatchObject({
      ok: true
    })
    expect(opened).toEqual([
      `runtime:env-a ${WORKTREE}`,
      `runtime:team%20box%2F2 ${WORKTREE}`,
      'folder f1'
    ])
    expect(runtimeCalls).toEqual([])

    await call('workspace.open', { workspaceId: WORKTREE })
    await call('workspace.open', { workspaceId: 'identity:k1' })
    expect(runtimeCalls).toEqual([
      { method: 'worktree.activate', params: { worktree: `id:${WORKTREE}` } },
      { method: 'worktree.activate', params: { worktree: 'identity:k1' } }
    ])
    expect(opened).toHaveLength(3)
  })

  it('workspace.open refuses a non-canonical paired-server id instead of trying this Orca', async () => {
    const { call, runtimeCalls, opened } = harness()
    for (const workspaceId of [
      'runtime:wsl:x|repo1::/a',
      'runtime:env%2Da|repo1::/home/me/app',
      'runtime:env-a|'
    ]) {
      expect(await call('workspace.open', { workspaceId })).toEqual({
        ok: false,
        code: 'invalid_params',
        error: 'this workspace is on a paired Orca server; only workspace.open takes its id'
      })
    }
    expect(runtimeCalls).toEqual([])
    expect(opened).toEqual([])
  })

  it('every other workspace method refuses a paired-server id without asking this Orca', async () => {
    const { call, runtimeCalls, opened } = harness()
    const attempts: [string, Record<string, unknown>][] = [
      ['workspace.rename', { workspaceId: ON_A, name: 'renamed' }],
      ['terminal.create', { workspaceId: ON_A }],
      ['terminal.list', { workspaceId: ON_A }],
      ['agent.launch', { workspaceId: ON_A, agent: 'claude' }],
      ['agents.list', { workspaceId: ON_A }],
      ['editor.open', { workspaceId: ON_A, path: 'README.md' }],
      // A non-canonical spelling of the same host is refused too, never read as a local id.
      ['terminal.create', { workspaceId: 'runtime:wsl:x|repo1::/a' }]
    ]
    for (const [method, params] of attempts) {
      expect(await call(method, params)).toEqual({
        ok: false,
        code: 'invalid_params',
        error: 'this workspace is on a paired Orca server; only workspace.open takes its id'
      })
    }
    expect(runtimeCalls).toEqual([])
    expect(opened).toEqual([])
  })
})
