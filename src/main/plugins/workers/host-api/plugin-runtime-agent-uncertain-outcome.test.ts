import { expect, it } from 'vitest'
import { executePluginHostCall } from './plugin-host-methods'
import type { PluginHostServices } from './plugin-host-method-bindings'
import type { PluginPairedRuntimeHosts } from './plugin-paired-runtime-hosts'

it.each([
  [
    'disconnects',
    'remote_runtime_unavailable',
    'The paired Orca server disconnected.',
    'the host disconnected after the request was sent; its result is unknown. Do not repeat the operation; ask the operator to inspect the selected host directly'
  ],
  [
    'times out',
    'runtime_timeout',
    'The paired Orca server did not answer in time.',
    'the request timed out after it was sent; its result is unknown. Do not repeat the operation; ask the operator to inspect the selected host directly'
  ]
])(
  'does not inspect or repeat an agent launch that %s after dispatch',
  async (_case, code, detail, message) => {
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
          throw Object.assign(new Error(detail), { code })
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
      error: message
    })
    expect(launches).toHaveLength(1)
    expect(worktreeListReads).toBe(1)
  }
)

it('preserves a confirmed agent workspace when canonical identity lookup fails', async () => {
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
    list: async () => [{ environmentId: 'wsl:orca-lab', offline: false }],
    call: async () => ({ repos: [] }),
    effect: async (_environmentId, method, _params, options) => {
      options.beforeEffect()
      if (method === 'repo.list') {
        return { repos: [project] }
      }
      if (method === 'worktree.list') {
        return { worktrees: [] }
      }
      if (method === 'agent.launch') {
        return {
          worktreeId: 'project::/worktrees/agent',
          outcome: { handle: 'remote-terminal' }
        }
      }
      if (method === 'worktree.show') {
        throw Object.assign(new Error('The WSL host went offline.'), {
          code: 'remote_runtime_unavailable'
        })
      }
      throw new Error(`unexpected ${method}`)
    }
  }

  const outcome = await executePluginHostCall({
    pluginId: 'acme.issues',
    method: 'workspace.create',
    params: {
      projectId: 'project',
      hostId: 'runtime:wsl%3Aorca-lab',
      name: 'agent',
      agent: 'claude'
    },
    surface: 'worker',
    grantedCapabilities: ['workspace:create', 'agent:launch'],
    services: {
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
    },
    audit: { record: async () => {} }
  })

  expect(outcome).toEqual({
    ok: false,
    code: 'action_failed',
    error:
      'the agent was launched and the workspace was created: runtime:wsl%3Aorca-lab|project::/worktrees/agent; Orca could not confirm its canonical workspace id. Do not repeat the operation; ask the operator to inspect the selected host directly'
  })
})

it('preserves partial create identities without catalogue recovery or a duplicate mutation', async () => {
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
  const run = async (method: 'worktree.create' | 'agent.launch', worktreeId: string) => {
    let catalogueWasRead = false
    let mutationWasSent = false
    const paired: PluginPairedRuntimeHosts = {
      list: async () => [{ environmentId: 'slow', offline: false }],
      call: async () => ({ repos: [] }),
      effect: async (_environmentId, called, _params, options) => {
        options.beforeEffect()
        if (called === 'repo.list') {
          return { repos: [project] }
        }
        if (called === 'worktree.list') {
          if (catalogueWasRead) {
            throw new Error('the partial result must not be reconstructed from the catalogue')
          }
          catalogueWasRead = true
          return { worktrees: [] }
        }
        if (called === method) {
          if (mutationWasSent) {
            throw new Error('the mutation must not be sent twice')
          }
          mutationWasSent = true
          throw Object.assign(new Error('git timed out after 180000ms.'), {
            code: 'worktree_create_partial',
            data: { reason: 'git_timeout', worktreeId, timeoutMs: 180_000 }
          })
        }
        throw new Error(`unexpected ${called}`)
      }
    }
    return executePluginHostCall({
      pluginId: 'acme.issues',
      method: 'workspace.create',
      params: {
        projectId: 'project',
        hostId: 'runtime:slow',
        name: method === 'agent.launch' ? 'agent' : 'issue',
        ...(method === 'agent.launch' ? { agent: 'claude' } : {})
      },
      surface: 'worker',
      grantedCapabilities:
        method === 'agent.launch' ? ['workspace:create', 'agent:launch'] : ['workspace:create'],
      services: {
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
      },
      audit: { record: async () => {} }
    })
  }

  await expect(run('worktree.create', 'project::/worktrees/issue')).resolves.toEqual({
    ok: false,
    code: 'action_failed',
    error:
      'Git timed out while creating the workspace; the selected host may contain a partial workspace or branch at runtime:slow|project::/worktrees/issue. Do not repeat the operation; ask the operator to inspect the selected host directly'
  })
  await expect(run('agent.launch', 'project::/worktrees/agent')).resolves.toEqual({
    ok: false,
    code: 'action_failed',
    error:
      'Git timed out while creating the workspace; the selected host may contain a partial workspace or branch at runtime:slow|project::/worktrees/agent. Do not repeat the operation; ask the operator to inspect the selected host directly'
  })
})
