import { expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { PLUGIN_PROJECT_LIST_LIMIT } from '#shared/plugins/workers/plugin-host-api-workspace-methods'
import { executePluginHostCall } from './plugin-host-methods'
import type { PluginHostServices } from './plugin-host-method-bindings'
import type { PluginPairedRuntimeHosts } from './plugin-paired-runtime-hosts'
import { listPluginProjects } from './plugin-host-workspace-list'

const identity = (name: string) => ({
  canonicalKey: `stored.invalid/${name}`,
  remoteName: 'origin',
  remoteUrl: `https://secret-token@forge.example/acme/${name}.git`
})

const repo = (id: string, path = `/${id}`) => ({
  id,
  kind: 'git',
  displayName: id,
  path,
  gitRemoteIdentity: identity(id)
})

function unusedServices(overrides: Partial<PluginHostServices>): PluginHostServices {
  return {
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
    settings: { getAll: () => ({}), set: () => ({ ok: true }) },
    ...overrides
  }
}

it('isolates paired project failures and exposes only credential-free remote identities', async () => {
  const paired: PluginPairedRuntimeHosts = {
    list: async () => [
      { environmentId: 'wsl:Ubuntu', offline: false },
      { environmentId: 'server-offline', offline: true },
      { environmentId: 'server-broken', offline: false }
    ],
    call: async (environmentId) => {
      if (environmentId === 'wsl:Ubuntu') {
        return { repos: [repo('same', '/home/acme/same')] }
      }
      throw new Error('unreadable')
    },
    effect: async () => {
      throw new Error('unexpected mutation')
    }
  }
  const localCall = vi.fn(async () => ({
    repos: [{ ...repo('same', '/desktop/same'), executionHostId: 'local' }]
  }))

  const result = await listPluginProjects(localCall, { pairedRuntimes: paired })

  expect(result).toEqual({
    projects: [
      {
        id: 'same',
        name: 'same',
        kind: 'git',
        hostId: 'local',
        path: '/desktop/same',
        hidden: false,
        gitRemoteIdentity: { canonicalKey: 'forge.example/acme/same' }
      },
      {
        id: 'same',
        name: 'same',
        kind: 'git',
        hostId: 'runtime:wsl%3AUbuntu',
        path: '/home/acme/same',
        hidden: false,
        gitRemoteIdentity: { canonicalKey: 'forge.example/acme/same' }
      }
    ],
    truncated: false,
    skippedHosts: [
      { hostId: 'runtime:server-offline', reason: 'offline' },
      { hostId: 'runtime:server-broken', reason: 'error' }
    ]
  })
  expect(JSON.stringify(result)).not.toContain('secret-token')
})

it('keeps the project limit and replaces a retained runtime twin in place', async () => {
  const hostId = toRuntimeExecutionHostId('wsl:Ubuntu')
  const local = Array.from({ length: PLUGIN_PROJECT_LIST_LIMIT }, (_, index) =>
    index === PLUGIN_PROJECT_LIST_LIMIT - 1
      ? { ...repo('wsl-project', '/retained'), executionHostId: hostId }
      : { ...repo(`local-${index}`), executionHostId: 'local' }
  )
  const paired: PluginPairedRuntimeHosts = {
    list: async () => [{ environmentId: 'wsl:Ubuntu', offline: false }],
    call: async () => ({ repos: [repo('wsl-project', '/home/acme/project'), repo('extra')] }),
    effect: async () => {
      throw new Error('unexpected mutation')
    }
  }

  const result = await listPluginProjects(async () => ({ repos: local }), {
    pairedRuntimes: paired
  })

  expect(result.projects).toHaveLength(PLUGIN_PROJECT_LIST_LIMIT)
  expect(result.projects.at(-1)).toMatchObject({
    id: 'wsl-project',
    hostId,
    path: '/home/acme/project'
  })
  expect(result.projects.some(({ id }) => id === 'extra')).toBe(false)
  expect(result.truncated).toBe(true)
})

it('routes creation to the selected runtime host without granting extra capabilities', async () => {
  const effects: { environmentId: string; method: string; params: unknown }[] = []
  const paired: PluginPairedRuntimeHosts = {
    list: async () => [],
    call: async () => ({ repos: [] }),
    effect: async (environmentId, method, params, options) => {
      options.beforeEffect()
      effects.push({ environmentId, method, params })
      if (method === 'repo.list') {
        return { repos: [repo('project')] }
      }
      if (method === 'worktree.list') {
        return { worktrees: [] }
      }
      if (method === 'worktree.create') {
        return { worktree: { id: 'project::/worktrees/issue' } }
      }
      throw new Error(`unexpected ${method}`)
    }
  }
  const services = unusedServices({
    pairedRuntimes: paired,
    runtimeRpc: async () => {
      throw new Error('local runtime must not receive a paired-host create')
    }
  })
  const input = {
    pluginId: 'acme.issues',
    method: 'workspace.create',
    params: {
      projectId: 'project',
      hostId: 'runtime:wsl%3Aorca-lab',
      name: 'issue',
      open: true
    },
    surface: 'worker' as const,
    services,
    audit: { record: async () => {} }
  }

  await expect(
    executePluginHostCall({
      ...input,
      params: { ...input.params, hostId: 'runtime:wsl:orca-lab' },
      grantedCapabilities: ['workspace:create']
    })
  ).resolves.toMatchObject({ ok: false, code: 'invalid_params' })
  expect(effects).toEqual([])

  await expect(executePluginHostCall({ ...input, grantedCapabilities: [] })).resolves.toMatchObject(
    {
      ok: false,
      code: 'capability_denied'
    }
  )
  expect(effects).toEqual([])

  await expect(
    executePluginHostCall({ ...input, grantedCapabilities: ['workspace:create'] })
  ).resolves.toEqual({
    ok: true,
    value: { workspaceId: 'runtime:wsl%3Aorca-lab|project::/worktrees/issue' }
  })
  expect(effects.map(({ environmentId, method }) => [environmentId, method])).toEqual([
    ['wsl:orca-lab', 'repo.list'],
    ['wsl:orca-lab', 'worktree.list'],
    ['wsl:orca-lab', 'worktree.create']
  ])
  expect(effects.at(-1)?.params).toMatchObject({
    repo: 'id:project',
    name: 'issue',
    activate: true,
    navigation: 'caller'
  })
})

it('starts a paired-host agent but never exposes its unscoped terminal handle', async () => {
  const paired: PluginPairedRuntimeHosts = {
    list: async () => [],
    call: async () => ({ repos: [] }),
    effect: async (_environmentId, method, _params, options) => {
      options.beforeEffect()
      if (method === 'repo.list') {
        return { repos: [repo('project')] }
      }
      if (method === 'worktree.list') {
        return { worktrees: [] }
      }
      if (method === 'agent.launch') {
        return { worktreeId: 'project::/worktrees/agent', outcome: { handle: 'local-collision' } }
      }
      throw new Error(`unexpected ${method}`)
    }
  }
  const outcome = await executePluginHostCall({
    pluginId: 'acme.issues',
    method: 'workspace.create',
    params: {
      projectId: 'project',
      hostId: 'runtime:server',
      name: 'agent',
      agent: 'claude'
    },
    surface: 'worker',
    grantedCapabilities: ['workspace:create', 'agent:launch'],
    services: unusedServices({ pairedRuntimes: paired }),
    audit: { record: async () => {} }
  })

  expect(outcome).toEqual({
    ok: true,
    value: { workspaceId: 'runtime:server|project::/worktrees/agent' }
  })
  expect(JSON.stringify(outcome)).not.toContain('local-collision')
})

it('reports an offline selected host as retryably unavailable', async () => {
  const paired: PluginPairedRuntimeHosts = {
    list: async () => [{ environmentId: 'offline', offline: true }],
    call: async () => {
      throw new Error('offline')
    },
    effect: async () => {
      throw new Error('connect failed')
    }
  }

  await expect(
    executePluginHostCall({
      pluginId: 'acme.issues',
      method: 'workspace.create',
      params: { projectId: 'project', hostId: 'runtime:offline', name: 'issue' },
      surface: 'worker',
      grantedCapabilities: ['workspace:create'],
      services: unusedServices({ pairedRuntimes: paired }),
      audit: { record: async () => {} }
    })
  ).resolves.toMatchObject({ ok: false, code: 'unavailable' })
})
