import { expect, it } from 'vitest'
import { executePluginHostCall } from './plugin-host-methods'
import type { PluginHostServices } from './plugin-host-method-bindings'
import type { PluginPairedRuntimeHosts } from './plugin-paired-runtime-hosts'

it('does not inspect or repeat an uncertain agent launch after dispatch', async () => {
  let worktreeListReads = 0
  const launches: unknown[] = []
  const project = {
    id: 'project',
    kind: 'git',
    displayName: 'project',
    path: '/project',
    gitRemoteIdentity: {
      canonicalKey: 'forge.example/acme/project',
      remoteName: 'origin',
      remoteUrl: 'https://forge.example/acme/project.git'
    }
  }
  const paired: PluginPairedRuntimeHosts = {
    list: async () => [{ environmentId: 'unstable', offline: false }],
    call: async () => ({ repos: [] }),
    effect: async (_environmentId, method, params, options) => {
      options.beforeEffect()
      if (method === 'repo.list') {
        return { repos: [project] }
      }
      if (method === 'worktree.list') {
        worktreeListReads += 1
        return { worktrees: [] }
      }
      if (method === 'agent.launch') {
        launches.push(params)
        throw Object.assign(new Error('The paired Orca server disconnected.'), {
          code: 'remote_runtime_unavailable'
        })
      }
      throw new Error(`unexpected ${method}`)
    }
  }
  const services: PluginHostServices = {
    pairedRuntimes: paired,
    resolveActiveWorktreeContext: async () => null,
    listWorktreeTerminals: async () => [],
    listAgentStatuses: () => [],
    sendTerminalText: async () => ({ accepted: false }),
    dispatchPluginNotification: async () => ({ delivered: false }),
    storage: {
      get: () => undefined,
      set: () => ({ ok: true }),
      delete: () => {},
      keys: () => []
    },
    secrets: {
      get: () => ({ ok: true, value: null }),
      set: () => ({ ok: true }),
      delete: () => {},
      protection: () => 'unavailable'
    },
    settings: { getAll: () => ({}), set: () => ({ ok: true }) }
  }

  const outcome = await executePluginHostCall({
    pluginId: 'acme.issues',
    method: 'workspace.create',
    params: {
      projectId: 'project',
      hostId: 'runtime:unstable',
      name: 'issue',
      agent: 'claude'
    },
    surface: 'worker',
    grantedCapabilities: ['workspace:create', 'agent:launch'],
    services,
    audit: { record: async () => {} }
  })

  expect(outcome).toEqual({
    ok: false,
    code: 'action_failed',
    error:
      'the host disconnected after the request was sent; its result is unknown. Do not repeat the operation; ask the operator to inspect the selected host directly'
  })
  expect(launches).toHaveLength(1)
  expect(worktreeListReads).toBe(1)
})
