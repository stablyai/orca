import { expect, it } from 'vitest'
import { executePluginHostCall } from './plugin-host-methods'
import type { PluginHostServices } from './plugin-host-method-bindings'
import type { PluginPairedRuntimeHosts } from './plugin-paired-runtime-hosts'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { WORKTREE_METHODS } from '../../../runtime/rpc/methods/workspaces/worktree'
import type { RuntimeManagedWorktreeCreateArgs } from '../../../runtime/workspaces/creation/runtime-managed-worktree-create-types'
import { pluginRuntimeRpc } from '../../runtime/plugin-runtime-rpc'
import { GitCommandTimeoutError } from '#shared/git/commands/git-command-timeout'
import { noClientBrowserPages } from '../../../runtime/rpc/testing/no-client-browser-pages.test-fixtures'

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

it('preserves a partial agent workspace identity without a duplicate mutation', async () => {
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
  const hostWorktrees: string[] = []
  const paired: PluginPairedRuntimeHosts = {
    list: async () => [{ environmentId: 'slow', offline: false }],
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
        const worktreeId = `project::/worktrees/agent-${hostWorktrees.length + 1}`
        hostWorktrees.push(worktreeId)
        throw Object.assign(new Error('git timed out after 180000ms.'), {
          code: 'worktree_create_partial',
          data: { reason: 'git_timeout', worktreeId, timeoutMs: 180_000 }
        })
      }
      throw new Error(`unexpected ${method}`)
    }
  }
  const outcome = executePluginHostCall({
    pluginId: 'acme.issues',
    method: 'workspace.create',
    params: {
      projectId: 'project',
      hostId: 'runtime:slow',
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

  await expect(outcome).resolves.toEqual({
    ok: false,
    code: 'action_failed',
    error:
      'Git timed out while creating the workspace; the selected host may contain a partial workspace or branch at runtime:slow|project::/worktrees/agent-1. Do not repeat the operation; ask the operator to inspect the selected host directly'
  })
  expect(hostWorktrees).toEqual(['project::/worktrees/agent-1'])
})

it('preserves a partial local worktree identity through the API 1.11 path', async () => {
  const hostWorktrees: string[] = []
  const localProject = {
    id: 'project',
    kind: 'git',
    displayName: 'project',
    path: '/project',
    gitRemoteIdentity: null
  }
  const runtime = {
    showRepo: async () => ({ id: 'project', path: '/project', kind: 'git' }),
    parts: {
      commands: { automations: {} },
      browser: noClientBrowserPages,
      host: { getRuntimeId: () => 'fixture-runtime' },
      layout: {
        answerLayoutWrite: async <T>(run: () => Promise<T>): Promise<T & { frameSeq: number }> => ({
          ...(await run()),
          frameSeq: 1
        })
      },
      workspaceCreation: {
        dedupeWorktreeCreate: async (_options: unknown, create: () => Promise<unknown>) => create(),
        createManagedWorktree: async (args: RuntimeManagedWorktreeCreateArgs) => {
          const worktreeId = 'project::/worktrees/local-slow'
          hostWorktrees.push(worktreeId)
          args.onUnregisteredCheckoutLeft?.(worktreeId)
          throw new GitCommandTimeoutError(180_000)
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies every runtime member reached before the injected Git timeout.
  const dispatch = pluginRuntimeRpc(runtime as unknown as OrcaRuntimeService, WORKTREE_METHODS)
  const services: PluginHostServices = {
    runtimeRpc: (method, params, options) => {
      if (method === 'repo.list') {
        return Promise.resolve({ repos: [localProject] })
      }
      if (method === 'worktree.list') {
        return Promise.resolve({ worktrees: [] })
      }
      return dispatch(method, params, options)
    },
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

  await expect(
    executePluginHostCall({
      pluginId: 'acme.issues',
      method: 'workspace.create',
      params: { projectId: 'project', name: 'local-slow' },
      surface: 'worker',
      grantedCapabilities: ['workspace:create'],
      services,
      audit: { record: async () => {} }
    })
  ).resolves.toEqual({
    ok: false,
    code: 'action_failed',
    error:
      'Git timed out while creating the workspace; the selected host may contain a partial workspace or branch at project::/worktrees/local-slow. Do not repeat the operation; ask the operator to inspect the selected host directly'
  })
  expect(hostWorktrees).toEqual(['project::/worktrees/local-slow'])
})
