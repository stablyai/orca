import { expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { PLUGIN_PROJECT_LIST_LIMIT } from '#shared/plugins/workers/plugin-host-api-workspace-methods'
import { executePluginHostCall } from './plugin-host-methods'
import type { PluginHostServices } from './plugin-host-method-bindings'
import type { PluginPairedRuntimeHosts } from './plugin-paired-runtime-hosts'
import type { PluginWslHosts } from './plugin-wsl-hosts'
import { listPluginProjects } from './plugin-host-workspace-list'
import { PluginHostCallError, pluginHostCallRevoked } from './plugin-host-call-scope'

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

function createdWslBoundary(
  waitForWslHostWorkspace: NonNullable<PluginHostServices['renderer']>['waitForWslHostWorkspace']
) {
  const worktree = { id: 'project::/worktrees/kept', instanceId: 'kept-instance' }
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
      if (method === 'worktree.create') {
        return { worktree }
      }
      throw new Error(`unexpected ${method}`)
    }
  }
  let opened = false
  const services = unusedServices({
    pairedRuntimes: paired,
    wslHosts: {
      list: async () => [{ environmentId: 'wsl:orca-lab', running: true }],
      movedTo: async () => null,
      call: async () => ({})
    },
    renderer: {
      openFile: async () => {},
      runAction: async () => {},
      openFolderWorkspace: async () => {},
      waitForWslHostWorkspace,
      openWslHostWorkspace: async () => void (opened = true)
    }
  })
  return { services, opened: () => opened }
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

it('marks project results incomplete when paired host discovery fails', async () => {
  const paired: PluginPairedRuntimeHosts = {
    list: async () => {
      throw new Error('paired host catalog unavailable')
    },
    call: async () => {
      throw new Error('unexpected host read')
    },
    effect: async () => {
      throw new Error('unexpected mutation')
    }
  }

  await expect(
    listPluginProjects(async () => ({ repos: [repo('local')] }), { pairedRuntimes: paired })
  ).resolves.toEqual({
    projects: [
      {
        id: 'local',
        name: 'local',
        kind: 'git',
        hostId: 'local',
        path: '/local',
        hidden: false,
        gitRemoteIdentity: { canonicalKey: 'forge.example/acme/local' }
      }
    ],
    truncated: true
  })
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

it('creates, lists and opens one WSL workspace by its canonical instance identity', async () => {
  const effects: { environmentId: string; method: string; params: unknown }[] = []
  const worktree = {
    id: 'project::/worktrees/issue',
    instanceId: 'instance-1',
    repoId: 'project',
    displayName: 'issue',
    path: '/worktrees/issue'
  }
  let created = false
  const paired: PluginPairedRuntimeHosts = {
    list: async () => [{ environmentId: 'wsl:orca-lab', offline: false }],
    call: async () => ({ repos: [repo('project')] }),
    effect: async (environmentId, method, params, options) => {
      options.beforeEffect()
      effects.push({ environmentId, method, params })
      if (method === 'repo.list') {
        return { repos: [repo('project')] }
      }
      if (method === 'worktree.list') {
        return { worktrees: created ? [worktree] : [] }
      }
      if (method === 'worktree.create') {
        created = true
        return { worktree }
      }
      throw new Error(`unexpected ${method}`)
    }
  }
  const opened: string[] = []
  const waited: string[] = []
  const services = unusedServices({
    pairedRuntimes: paired,
    runtimeRpc: async (method) => {
      if (method === 'worktree.list') {
        return { worktrees: [] }
      }
      if (method === 'repo.list') {
        return { repos: [] }
      }
      if (method === 'folderWorkspace.list') {
        return { folderWorkspaces: [] }
      }
      throw new Error(`unexpected local ${method}`)
    },
    wslHosts: {
      list: async () => [{ environmentId: 'wsl:orca-lab', running: true }],
      movedTo: async () => null,
      call: async (_environmentId, method) => {
        if (method === 'worktree.list') {
          return { worktrees: created ? [worktree] : [] }
        }
        if (method === 'repo.list') {
          return { repos: [repo('project')] }
        }
        if (method === 'folderWorkspace.list') {
          return { folderWorkspaces: [] }
        }
        throw new Error(`unexpected WSL ${method}`)
      }
    },
    renderer: {
      openFile: async () => {},
      runAction: async () => {},
      openFolderWorkspace: async () => {},
      waitForWslHostWorkspace: async (workspaceId) => void waited.push(workspaceId),
      openWslHostWorkspace: async (workspaceId) => void opened.push(workspaceId)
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

  const creation = await executePluginHostCall({
    ...input,
    grantedCapabilities: ['workspace:create']
  })
  expect(creation).toEqual({
    ok: true,
    value: { workspaceId: 'identity:wt2:runtime%3Awsl%253Aorca-lab:instance-1' }
  })
  expect(waited).toEqual(['identity:wt2:runtime%3Awsl%253Aorca-lab:instance-1'])
  expect(opened).toEqual(['identity:wt2:runtime%3Awsl%253Aorca-lab:instance-1'])

  const listing = await executePluginHostCall({
    pluginId: input.pluginId,
    method: 'workspace.list',
    params: {},
    surface: input.surface,
    grantedCapabilities: ['workspace:read'],
    services,
    audit: input.audit
  })
  expect(listing).toMatchObject({
    ok: true,
    value: {
      workspaces: [
        {
          id: 'identity:wt2:runtime%3Awsl%253Aorca-lab:instance-1',
          projectId: 'project',
          hostId: 'runtime:wsl%3Aorca-lab'
        }
      ]
    }
  })
  await expect(
    executePluginHostCall({
      pluginId: input.pluginId,
      method: 'project.list',
      params: {},
      surface: input.surface,
      grantedCapabilities: ['workspace:read'],
      services,
      audit: input.audit
    })
  ).resolves.toMatchObject({
    ok: true,
    value: {
      projects: [{ id: 'project', hostId: 'runtime:wsl%3Aorca-lab' }]
    }
  })

  await expect(
    executePluginHostCall({
      pluginId: input.pluginId,
      method: 'workspace.open',
      params: { workspaceId: 'identity:wt2:runtime%3Awsl%253Aorca-lab:instance-1' },
      surface: input.surface,
      grantedCapabilities: ['workspace:write'],
      services,
      audit: input.audit
    })
  ).resolves.toEqual({ ok: true, value: { opened: true } })
  expect(waited).toEqual([
    'identity:wt2:runtime%3Awsl%253Aorca-lab:instance-1',
    'identity:wt2:runtime%3Awsl%253Aorca-lab:instance-1'
  ])
  expect(opened).toEqual([
    'identity:wt2:runtime%3Awsl%253Aorca-lab:instance-1',
    'identity:wt2:runtime%3Awsl%253Aorca-lab:instance-1'
  ])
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

it('opens the exact WSL workspace after a cold host finishes connecting', async () => {
  vi.useFakeTimers()
  const workspaceId = 'identity:wt2:runtime%3Awsl%253Aorca-lab:cold-instance'
  const firstRead = Promise.withResolvers<void>()
  const subscribed = Promise.withResolvers<void>()
  const statusListeners = new Set<() => void>()
  let connecting = true
  let listReads = 0
  const catalogWaits: number[] = []
  const wslHosts: PluginWslHosts & { onChanged(listener: () => void): () => void } = {
    list: async () => {
      listReads += 1
      const snapshot = [{ environmentId: 'wsl:orca-lab', running: !connecting, connecting }]
      firstRead.resolve()
      return snapshot
    },
    onChanged: (listener) => {
      statusListeners.add(listener)
      subscribed.resolve()
      return () => statusListeners.delete(listener)
    },
    movedTo: async () => null,
    call: async () => ({})
  }
  const opened: string[] = []
  const opening = executePluginHostCall({
    pluginId: 'acme.issues',
    method: 'workspace.open',
    params: { workspaceId },
    surface: 'worker',
    grantedCapabilities: ['workspace:write'],
    services: unusedServices({
      wslHosts,
      renderer: {
        openFile: async () => {},
        runAction: async () => {},
        openFolderWorkspace: async () => {},
        waitForWslHostWorkspace: async (_workspaceId, hosts, timeoutMs) => {
          catalogWaits.push(timeoutMs)
          if (!hosts?.find(({ environmentId }) => environmentId === 'wsl:orca-lab')?.running) {
            throw new PluginHostCallError('action_failed', 'That WSL host is not running.')
          }
        },
        openWslHostWorkspace: async (id) => void opened.push(id)
      }
    }),
    audit: { record: async () => {} }
  })
  await firstRead.promise
  await subscribed.promise
  setTimeout(() => {
    connecting = false
    for (const listener of statusListeners) {
      listener()
    }
  }, 8_000)
  await vi.advanceTimersByTimeAsync(8_000)
  await expect(opening).resolves.toEqual({ ok: true, value: { opened: true } })
  expect(opened).toEqual([workspaceId])
  expect(listReads).toBeGreaterThanOrEqual(2)
  expect(catalogWaits).toEqual([7_000])
  expect(statusListeners).toHaveLength(0)
  vi.useRealTimers()
})

it('does not wait for or wake a WSL host that is actually stopped', async () => {
  const workspaceId = 'identity:wt2:runtime%3Awsl%253Aorca-lab:stopped-instance'
  let subscriptions = 0
  let catalogWaits = 0
  const opened: string[] = []
  const outcome = await executePluginHostCall({
    pluginId: 'acme.issues',
    method: 'workspace.open',
    params: { workspaceId },
    surface: 'worker',
    grantedCapabilities: ['workspace:write'],
    services: unusedServices({
      wslHosts: {
        list: async () => [{ environmentId: 'wsl:orca-lab', running: false, connecting: false }],
        onChanged: () => {
          subscriptions += 1
          return () => {}
        },
        movedTo: async () => null,
        call: async () => {
          throw new Error('must not wake or call the stopped host')
        }
      },
      renderer: {
        openFile: async () => {},
        runAction: async () => {},
        openFolderWorkspace: async () => {},
        waitForWslHostWorkspace: async () => {
          catalogWaits += 1
        },
        openWslHostWorkspace: async (id) => void opened.push(id)
      }
    }),
    audit: { record: async () => {} }
  })
  expect(outcome).toEqual({
    ok: false,
    code: 'unavailable',
    error: 'That WSL host is not running.'
  })
  expect(subscriptions).toBe(0)
  expect(catalogWaits).toBe(0)
  expect(opened).toEqual([])
})
it('bounds a connecting WSL open and cleans up without opening', async () => {
  vi.useFakeTimers()
  const workspaceId = 'identity:wt2:runtime%3Awsl%253Aorca-lab:waiting-instance'
  const subscribed = Promise.withResolvers<void>()
  const statusListeners = new Set<() => void>()
  const opened: string[] = []
  const opening = executePluginHostCall({
    pluginId: 'acme.issues',
    method: 'workspace.open',
    params: { workspaceId },
    surface: 'worker',
    grantedCapabilities: ['workspace:write'],
    services: unusedServices({
      wslHosts: {
        list: async () => [{ environmentId: 'wsl:orca-lab', running: false, connecting: true }],
        onChanged: (listener) => {
          statusListeners.add(listener)
          subscribed.resolve()
          return () => statusListeners.delete(listener)
        },
        movedTo: async () => null,
        call: async () => ({})
      },
      renderer: {
        openFile: async () => {},
        runAction: async () => {},
        openFolderWorkspace: async () => {},
        waitForWslHostWorkspace: async () => {
          throw new Error('catalog wait must not begin while the host is connecting')
        },
        openWslHostWorkspace: async (id) => void opened.push(id)
      }
    }),
    audit: { record: async () => {} }
  })

  await subscribed.promise
  await vi.advanceTimersByTimeAsync(15_000)

  await expect(opening).resolves.toEqual({
    ok: false,
    code: 'unavailable',
    error: 'That WSL host is still connecting. Try opening the workspace again later.'
  })
  expect(statusListeners).toHaveLength(0)
  expect(opened).toEqual([])
  vi.useRealTimers()
})

it('rechecks approval after a connecting WSL host becomes ready', async () => {
  const workspaceId = 'identity:wt2:runtime%3Awsl%253Aorca-lab:revoked-instance'
  const subscribed = Promise.withResolvers<void>()
  const statusListeners = new Set<() => void>()
  let connecting = true
  let active = true
  const opened: string[] = []
  const opening = executePluginHostCall({
    pluginId: 'acme.issues',
    method: 'workspace.open',
    params: { workspaceId },
    surface: 'worker',
    grantedCapabilities: ['workspace:write'],
    services: unusedServices({
      wslHosts: {
        list: async () => [{ environmentId: 'wsl:orca-lab', running: !connecting, connecting }],
        onChanged: (listener) => {
          statusListeners.add(listener)
          subscribed.resolve()
          return () => statusListeners.delete(listener)
        },
        movedTo: async () => null,
        call: async () => ({})
      },
      renderer: {
        openFile: async () => {},
        runAction: async () => {},
        openFolderWorkspace: async () => {},
        waitForWslHostWorkspace: async () => {},
        openWslHostWorkspace: async (id) => void opened.push(id)
      }
    }),
    scope: {
      assertActive: () => {
        if (!active) {
          throw pluginHostCallRevoked()
        }
      }
    },
    audit: { record: async () => {} }
  })

  await subscribed.promise
  connecting = false
  active = false
  for (const listener of statusListeners) {
    listener()
  }

  await expect(opening).resolves.toEqual({
    ok: false,
    code: 'consent_required',
    error: 'plugin is no longer enabled'
  })
  expect(statusListeners).toHaveLength(0)
  expect(opened).toEqual([])
})

it('returns a WSL agent workspace by instance without exposing its terminal handle', async () => {
  let launchParams: unknown
  const opened: string[] = []
  const waited: string[] = []
  const paired: PluginPairedRuntimeHosts = {
    list: async () => [],
    call: async () => ({ repos: [] }),
    effect: async (_environmentId, method, params, options) => {
      options.beforeEffect()
      if (method === 'repo.list') {
        return { repos: [repo('project')] }
      }
      if (method === 'worktree.list') {
        return { worktrees: [] }
      }
      if (method === 'agent.launch') {
        launchParams = params
        return { worktreeId: 'project::/worktrees/agent', outcome: { handle: 'local-collision' } }
      }
      if (method === 'worktree.show') {
        return {
          worktree: { id: 'project::/worktrees/agent', instanceId: 'agent-instance' }
        }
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
      agent: 'claude',
      open: true
    },
    surface: 'worker',
    grantedCapabilities: ['workspace:create', 'agent:launch'],
    services: unusedServices({
      pairedRuntimes: paired,
      wslHosts: {
        list: async () => [{ environmentId: 'wsl:orca-lab', running: true }],
        movedTo: async () => null,
        call: async () => ({})
      },
      renderer: {
        openFile: async () => {},
        runAction: async () => {},
        openFolderWorkspace: async () => {},
        waitForWslHostWorkspace: async (workspaceId) => void waited.push(workspaceId),
        openWslHostWorkspace: async (workspaceId) => void opened.push(workspaceId)
      }
    }),
    audit: { record: async () => {} }
  })

  expect(outcome).toEqual({
    ok: true,
    value: { workspaceId: 'identity:wt2:runtime%3Awsl%253Aorca-lab:agent-instance' }
  })
  expect(launchParams).toMatchObject({
    target: {
      create: { activate: true, navigation: 'caller' }
    },
    presentation: 'focused'
  })
  expect(JSON.stringify(outcome)).not.toContain('local-collision')
  expect(waited).toEqual(['identity:wt2:runtime%3Awsl%253Aorca-lab:agent-instance'])
  expect(opened).toEqual(['identity:wt2:runtime%3Awsl%253Aorca-lab:agent-instance'])
})

it('preserves the created WSL workspace id when listing it times out', async () => {
  const boundary = createdWslBoundary(async (workspaceId) => {
    throw new PluginHostCallError('action_failed', `This window does not list ${workspaceId}.`)
  })

  const outcome = await executePluginHostCall({
    pluginId: 'acme.issues',
    method: 'workspace.create',
    params: {
      projectId: 'project',
      hostId: 'runtime:wsl%3Aorca-lab',
      name: 'kept',
      open: true
    },
    surface: 'worker',
    grantedCapabilities: ['workspace:create'],
    services: boundary.services,
    audit: { record: async () => {} }
  })

  expect(outcome).toEqual({
    ok: false,
    code: 'action_failed',
    error:
      'This window does not list identity:wt2:runtime%3Awsl%253Aorca-lab:kept-instance; the workspace was created: identity:wt2:runtime%3Awsl%253Aorca-lab:kept-instance'
  })
  expect(boundary.opened()).toBe(false)
})

it('rechecks plugin approval after a created WSL workspace becomes listed', async () => {
  let active = true
  const boundary = createdWslBoundary(async () => {
    active = false
  })

  const outcome = await executePluginHostCall({
    pluginId: 'acme.issues',
    method: 'workspace.create',
    params: {
      projectId: 'project',
      hostId: 'runtime:wsl%3Aorca-lab',
      name: 'kept',
      open: true
    },
    surface: 'worker',
    grantedCapabilities: ['workspace:create'],
    services: boundary.services,
    scope: {
      assertActive: () => {
        if (!active) {
          throw pluginHostCallRevoked()
        }
      }
    },
    audit: { record: async () => {} }
  })

  expect(outcome).toEqual({
    ok: false,
    code: 'consent_required',
    error:
      'plugin is no longer enabled; the workspace was created: identity:wt2:runtime%3Awsl%253Aorca-lab:kept-instance'
  })
  expect(boundary.opened()).toBe(false)
})

it('reports a host lost before creation dispatch as retryably unavailable', async () => {
  const worktrees: unknown[] = []
  const paired: PluginPairedRuntimeHosts = {
    list: async () => [{ environmentId: 'offline', offline: false }],
    call: async () => ({ repos: [] }),
    effect: async (_environmentId, method, _params, options) => {
      if (method === 'repo.list') {
        options.beforeEffect()
        return { repos: [repo('project')] }
      }
      if (method === 'worktree.list') {
        options.beforeEffect()
        return { worktrees }
      }
      if (method === 'worktree.create') {
        throw Object.assign(new Error('The paired Orca server is not connected.'), {
          code: 'remote_runtime_unavailable',
          data: { requestSent: false }
        })
      }
      throw new Error(`unexpected ${method}`)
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
  ).resolves.toEqual({
    ok: false,
    code: 'unavailable',
    error: 'the selected host is offline'
  })
  expect(worktrees).toEqual([])
})

it('reports an uncertain result without inviting a duplicate after creation dispatch', async () => {
  const worktrees: {
    id: string
    instanceId: string
    repoId: string
    path: string
    displayName: string
  }[] = []
  const paired: PluginPairedRuntimeHosts = {
    list: async () => [{ environmentId: 'unstable', offline: false }],
    call: async () => ({ repos: [] }),
    effect: async (_environmentId, method, _params, options) => {
      options.beforeEffect()
      if (method === 'repo.list') {
        return { repos: [repo('project')] }
      }
      if (method === 'worktree.list') {
        return { worktrees }
      }
      if (method === 'worktree.create') {
        const ordinal = worktrees.length + 1
        worktrees.push({
          id: `project::/worktrees/issue-${ordinal}`,
          instanceId: `issue-${ordinal}`,
          repoId: 'project',
          path: `/worktrees/issue-${ordinal}`,
          displayName: 'issue'
        })
        throw Object.assign(new Error('The paired Orca server did not answer in time.'), {
          code: 'runtime_timeout'
        })
      }
      throw new Error(`unexpected ${method}`)
    }
  }
  const first = await executePluginHostCall({
    pluginId: 'acme.issues',
    method: 'workspace.create',
    params: { projectId: 'project', hostId: 'runtime:unstable', name: 'issue' },
    surface: 'worker',
    grantedCapabilities: ['workspace:create'],
    services: unusedServices({ pairedRuntimes: paired }),
    audit: { record: async () => {} }
  })

  expect(worktrees).toHaveLength(1)
  expect(first).toEqual({
    ok: false,
    code: 'action_failed',
    error:
      'the host disconnected after the request was sent; its result is unknown. Do not repeat the operation; ask the operator to inspect the selected host directly'
  })
})
