import { describe, expect, it, vi } from 'vitest'
import { listPluginWorkspaces } from './plugin-host-workspace-list'
import { getBoundPluginHostMethod } from './plugin-host-method-bindings'
import { bindPluginHostServices, type PluginRuntimeDelegate } from './plugin-host-service-bindings'
import { UNSCOPED_PLUGIN_HOST_CALL } from './plugin-host-call-scope'
import { pluginFrameEventPayload, pluginFrameWorkspaceContext } from './plugin-workspace-projection'
import {
  readPluginWorkspaceChange,
  watchPluginWorkspaceContext
} from '../../runtime/plugin-runtime-binding'
import type { PluginRuntimeRpc } from './plugin-host-runtime-call'

function createDelegate(
  context: Awaited<ReturnType<PluginRuntimeDelegate['resolveActiveWorktreeContext']>>,
  callRuntime: PluginRuntimeRpc
): PluginRuntimeDelegate {
  return {
    resolveActiveWorktreeContext: async () => context,
    listTerminals: async () => ({ terminals: [] }),
    sendTerminal: async () => ({ accepted: true }),
    dispatchPluginNotification: async () => ({ delivered: true }),
    callRuntime
  }
}

async function runReadContextScenario(input: {
  context: Awaited<ReturnType<PluginRuntimeDelegate['resolveActiveWorktreeContext']>>
  rpc: PluginRuntimeRpc
}) {
  const readContext = getBoundPluginHostMethod('workspace.readContext')
  if (!readContext) {
    throw new Error('missing workspace.readContext')
  }
  const delegate = createDelegate(input.context, input.rpc)
  const services = bindPluginHostServices({ delegate, pluginsDataDir: '/tmp/unused-plugins' })
  const prepared = readContext.prepare(undefined)
  expect(prepared.ok).toBe(true)
  if (!prepared.ok) {
    throw new Error(prepared.issue)
  }
  const workerResult = await prepared.execute({
    pluginId: 'p',
    surface: 'worker',
    services,
    scope: UNSCOPED_PLUGIN_HOST_CALL
  })
  const panelResult = await prepared.execute({
    pluginId: 'p',
    surface: 'panel',
    services,
    scope: UNSCOPED_PLUGIN_HOST_CALL
  })
  const change = await readPluginWorkspaceChange(delegate)
  return {
    worker: workerResult?.value,
    panel: panelResult?.value,
    change: change.change.context
  }
}

describe('plugin bot attribution', () => {
  it('marks bot home folders, bot-owned worktrees, and excludes person or paired remote folders in workspace.list', async () => {
    const rpc: PluginRuntimeRpc = async (method) => {
      switch (method) {
        case 'worktree.list':
          return {
            worktrees: [
              {
                id: 'r1::/wt/bot-owned',
                repoId: 'r1',
                displayName: 'bot-wt',
                path: '/wt/bot-owned',
                branch: 'refs/heads/feat/bot',
                hostId: 'local',
                botOwner: { botId: 'bot-1' }
              },
              {
                id: 'r1::/wt/unknown-bot',
                repoId: 'r1',
                displayName: 'unknown-bot-wt',
                path: '/wt/unknown-bot',
                branch: 'refs/heads/feat/other',
                hostId: 'local',
                botOwner: { botId: 'bot-missing' }
              },
              {
                id: 'r1::/wt/person',
                repoId: 'r1',
                displayName: 'person-wt',
                path: '/wt/person',
                branch: 'refs/heads/main',
                hostId: 'local'
              }
            ]
          }
        case 'repo.list':
          return {
            repos: [{ id: 'r1', displayName: 'orca', kind: 'git', executionHostId: 'local' }]
          }
        case 'folderWorkspace.list':
          return {
            folderWorkspaces: [
              {
                id: 'folder-bot-home',
                name: 'Reviewer',
                folderPath: '/profile/bots/reviewer',
                executionHostId: null
              },
              {
                id: 'folder-bot-home',
                name: 'Remote Twin',
                folderPath: '/remote/work',
                executionHostId: 'runtime:remote-1'
              },
              {
                id: 'folder-person',
                name: 'Scratch',
                folderPath: '/home/me/scratch',
                executionHostId: 'local'
              }
            ]
          }
        case 'bots.list':
          return {
            bots: [
              {
                id: 'bot-1',
                name: 'Reviewer Bot',
                folderWorkspaceId: 'folder-bot-home'
              }
            ]
          }
        default:
          throw new Error(`unexpected ${method}`)
      }
    }

    const result = await listPluginWorkspaces(rpc, false)
    const byPath = new Map(result.workspaces.map((row) => [row.path, row]))

    expect(byPath.get('/wt/bot-owned')?.bot).toEqual({ id: 'bot-1', name: 'Reviewer Bot' })
    expect(byPath.get('/wt/unknown-bot')?.bot).toEqual({ id: 'bot-missing', name: '' })
    expect(byPath.get('/wt/person')?.bot).toBeNull()

    const botHome = byPath.get('/profile/bots/reviewer')
    expect(botHome).toMatchObject({
      kind: 'folder',
      project: null,
      projectId: null,
      bot: { id: 'bot-1', name: 'Reviewer Bot' }
    })

    // Paired remote folder sharing the same folder.id must not be attributed to the local bot.
    expect(byPath.get('/remote/work')?.bot).toBeNull()
    expect(byPath.get('/home/me/scratch')?.bot).toBeNull()
  })

  it('degrades gracefully to bot: null in workspace.list when bots.list rejects', async () => {
    const rpc: PluginRuntimeRpc = async (method) => {
      switch (method) {
        case 'worktree.list':
          return {
            worktrees: [
              {
                id: 'r1::/wt/person',
                repoId: 'r1',
                displayName: 'person-wt',
                path: '/wt/person',
                branch: 'refs/heads/main',
                hostId: 'local'
              }
            ]
          }
        case 'repo.list':
          return { repos: [{ id: 'r1', displayName: 'orca', kind: 'git' }] }
        case 'folderWorkspace.list':
          return {
            folderWorkspaces: [
              { id: 'folder-1', name: 'Notes', folderPath: '/tmp/notes', executionHostId: null }
            ]
          }
        case 'bots.list':
          throw new Error('bots.list unavailable')
        default:
          throw new Error(`unexpected ${method}`)
      }
    }

    const result = await listPluginWorkspaces(rpc, false)
    expect(result.workspaces.map((row) => row.bot)).toEqual([null, null])
  })

  it('attributes workspace.readContext (worker and panel) and readPluginWorkspaceChange for bot home, bot worktree, person workspace, and paired remote folder', async () => {
    const botsList = {
      bots: [{ id: 'bot-1', name: 'Reviewer Bot', folderWorkspaceId: 'folder-bot-home' }]
    }

    // 1. Focused bot home folder
    const botHome = await runReadContextScenario({
      context: {
        worktreeId: 'folder:folder-bot-home',
        path: '/profile/bots/reviewer',
        branch: '',
        displayName: 'Reviewer'
      },
      rpc: async (method) => {
        if (method === 'folderWorkspace.show') {
          return { folderWorkspace: { id: 'folder-bot-home', executionHostId: null } }
        }
        if (method === 'bots.list') {
          return botsList
        }
        throw new Error(`unexpected ${method}`)
      }
    })
    expect(botHome.worker).toMatchObject({ bot: { id: 'bot-1', name: 'Reviewer Bot' } })
    expect(botHome.panel).toMatchObject({ bot: { id: 'bot-1', name: 'Reviewer Bot' } })
    expect(botHome.change).toMatchObject({ bot: { id: 'bot-1', name: 'Reviewer Bot' } })
    expect(pluginFrameWorkspaceContext(botHome.change)).toMatchObject({
      bot: { id: 'bot-1', name: 'Reviewer Bot' }
    })
    expect(pluginFrameEventPayload('workspace.changed', { context: botHome.change })).toMatchObject(
      {
        context: { bot: { id: 'bot-1', name: 'Reviewer Bot' } }
      }
    )

    // 2. Focused bot-owned Git worktree (raw id stripped on panel, bot preserved)
    const botWt = await runReadContextScenario({
      context: {
        worktreeId: 'r1::/wt/bot-owned',
        path: '/wt/bot-owned',
        branch: 'refs/heads/feat/bot',
        displayName: 'bot-wt'
      },
      rpc: async (method) => {
        if (method === 'worktree.show') {
          return { worktree: { id: 'r1::/wt/bot-owned', botOwner: { botId: 'bot-1' } } }
        }
        if (method === 'bots.list') {
          return botsList
        }
        throw new Error(`unexpected ${method}`)
      }
    })
    expect(botWt.worker).toMatchObject({
      workspaceId: 'r1::/wt/bot-owned',
      bot: { id: 'bot-1', name: 'Reviewer Bot' }
    })
    expect(botWt.panel).toMatchObject({ bot: { id: 'bot-1', name: 'Reviewer Bot' } })
    expect(botWt.panel).not.toHaveProperty('workspaceId')
    expect(botWt.change).toMatchObject({ bot: { id: 'bot-1', name: 'Reviewer Bot' } })

    // 3. Focused person Git worktree (zero bots.list calls)
    const personRpc = vi.fn<PluginRuntimeRpc>(async (method) => {
      if (method === 'worktree.show') {
        return { worktree: { id: 'r1::/wt/person' } }
      }
      throw new Error(`unexpected ${method}`)
    })
    const personWt = await runReadContextScenario({
      context: {
        worktreeId: 'r1::/wt/person',
        path: '/wt/person',
        branch: 'refs/heads/main',
        displayName: 'person-wt'
      },
      rpc: personRpc
    })
    expect(personWt.worker).toMatchObject({ bot: null })
    expect(personWt.panel).toMatchObject({ bot: null })
    expect(personWt.change).toMatchObject({ bot: null })
    expect(personRpc.mock.calls.some(([method]) => method === 'bots.list')).toBe(false)

    // 4. Paired remote folder sharing folder.id with a local bot gets bot: null via folderWorkspace.show
    const remoteViaShow = await runReadContextScenario({
      context: {
        worktreeId: 'folder:folder-bot-home',
        path: '/remote/work',
        branch: '',
        displayName: 'Remote Twin'
      },
      rpc: async (method) => {
        if (method === 'folderWorkspace.show') {
          return { folderWorkspace: { id: 'folder-bot-home', executionHostId: 'runtime:remote-1' } }
        }
        if (method === 'bots.list') {
          return botsList
        }
        throw new Error(`unexpected ${method}`)
      }
    })
    expect(remoteViaShow.worker).toMatchObject({ bot: null })
    expect(remoteViaShow.panel).toMatchObject({ bot: null })
    expect(remoteViaShow.change).toMatchObject({ bot: null })

    // 5. Paired remote folder carrying hostId directly gets bot: null without misattribution
    const remoteViaHostId = await runReadContextScenario({
      context: Object.assign(
        {
          worktreeId: 'folder:folder-bot-home',
          path: '/remote/work',
          branch: '',
          displayName: 'Remote Twin'
        },
        { hostId: 'runtime:remote-1' }
      ),
      rpc: async (method) => {
        if (method === 'folderWorkspace.show') {
          return { folderWorkspace: null }
        }
        if (method === 'bots.list') {
          return botsList
        }
        throw new Error(`unexpected ${method}`)
      }
    })
    expect(remoteViaHostId.worker).toMatchObject({ bot: null })
    expect(remoteViaHostId.change).toMatchObject({ bot: null })
  })

  it('attributes a remote folder carrying hostId when folderWorkspace.show matches host and botOwner', async () => {
    const botsList = {
      bots: [{ id: 'bot-1', name: 'Reviewer Bot', folderWorkspaceId: 'folder-bot-home' }]
    }
    const result = await runReadContextScenario({
      context: Object.assign(
        {
          worktreeId: 'folder:folder-remote-bot',
          path: '/remote/bot-folder',
          branch: '',
          displayName: 'Remote Bot Folder'
        },
        { hostId: 'runtime:remote-1' }
      ),
      rpc: async (method) => {
        if (method === 'folderWorkspace.show') {
          return {
            folderWorkspace: {
              id: 'folder-remote-bot',
              executionHostId: 'runtime:remote-1',
              botOwner: { botId: 'bot-1' }
            }
          }
        }
        if (method === 'bots.list') {
          return botsList
        }
        throw new Error(`unexpected ${method}`)
      }
    })
    expect(result.worker).toMatchObject({ bot: { id: 'bot-1', name: 'Reviewer Bot' } })
    expect(result.panel).toMatchObject({ bot: { id: 'bot-1', name: 'Reviewer Bot' } })
    expect(result.change).toMatchObject({ bot: { id: 'bot-1', name: 'Reviewer Bot' } })
  })

  it('ignores colliding local folder botOwner when remote folder context carries hostId', async () => {
    const botsList = {
      bots: [{ id: 'bot-1', name: 'Reviewer Bot', folderWorkspaceId: 'folder-bot-home' }]
    }
    const result = await runReadContextScenario({
      context: Object.assign(
        {
          worktreeId: 'folder:folder-bot-home',
          path: '/remote/work',
          branch: '',
          displayName: 'Remote Twin'
        },
        { hostId: 'runtime:remote-1' }
      ),
      rpc: async (method) => {
        if (method === 'folderWorkspace.show') {
          return {
            folderWorkspace: {
              id: 'folder-bot-home',
              executionHostId: null,
              botOwner: { botId: 'bot-1' }
            }
          }
        }
        if (method === 'bots.list') {
          return botsList
        }
        throw new Error(`unexpected ${method}`)
      }
    })
    expect(result.worker).toMatchObject({ bot: null })
    expect(result.panel).toMatchObject({ bot: null })
    expect(result.change).toMatchObject({ bot: null })
  })

  it('skips unqualified worktree.show and returns bot: null for paired remote Git worktrees', async () => {
    const botsList = {
      bots: [{ id: 'bot-1', name: 'Reviewer Bot', folderWorkspaceId: 'folder-bot-home' }]
    }
    const rpc = vi.fn<PluginRuntimeRpc>(async (method) => {
      if (method === 'worktree.show') {
        return { worktree: { id: 'r1::/wt/bot-owned', botOwner: { botId: 'bot-1' } } }
      }
      if (method === 'bots.list') {
        return botsList
      }
      throw new Error(`unexpected ${method}`)
    })
    const result = await runReadContextScenario({
      context: Object.assign(
        {
          worktreeId: 'r1::/wt/bot-owned',
          path: '/remote/wt/bot-owned',
          branch: 'refs/heads/feat/bot',
          displayName: 'remote-wt'
        },
        { hostId: 'runtime:remote-1' }
      ),
      rpc
    })
    expect(result.worker).toMatchObject({ bot: null })
    expect(result.panel).toMatchObject({ bot: null })
    expect(result.change).toMatchObject({ bot: null })
    expect(rpc.mock.calls.filter(([method]) => method === 'worktree.show')).toHaveLength(0)
    expect(rpc.mock.calls.filter(([method]) => method === 'bots.list')).toHaveLength(0)
  })

  it('re-emits workspace.changed when the bots save domain updates a bot name', async () => {
    let botName = 'Old Name'
    const listeners: {
      onState: ((domains: readonly string[] | undefined) => void) | null
      onSession: (() => void) | null
    } = {
      onState: null,
      onSession: null
    }
    const emitted: unknown[] = []

    const delegate = createDelegate(
      {
        worktreeId: 'folder:folder-bot-home',
        path: '/profile/bots/reviewer',
        branch: '',
        displayName: 'Reviewer'
      },
      async (method) => {
        if (method === 'folderWorkspace.show') {
          return { folderWorkspace: { id: 'folder-bot-home', executionHostId: null } }
        }
        if (method === 'bots.list') {
          return {
            bots: [{ id: 'bot-1', name: botName, folderWorkspaceId: 'folder-bot-home' }]
          }
        }
        throw new Error(`unexpected ${method}`)
      }
    )

    const stop = watchPluginWorkspaceContext({
      delegate,
      events: {
        wantsEvent: (event) => event === 'workspace.changed',
        emitEvent: (_event, payload) => {
          emitted.push(payload)
        }
      },
      onSessionWritten: (listener) => {
        listeners.onSession = listener
        return () => {}
      },
      onStateWritten: (listener) => {
        listeners.onState = listener
        return () => {}
      },
      delayMs: 5
    })

    try {
      const { onSession, onState } = listeners
      if (!onSession || !onState) {
        throw new Error('expected workspace context watchers to register listeners')
      }
      onSession()
      await vi.waitFor(() => {
        expect(emitted).toHaveLength(1)
      })
      expect(emitted[0]).toMatchObject({
        context: { bot: { id: 'bot-1', name: 'Old Name' } }
      })

      botName = 'Renamed Bot'
      onState(['bots'])
      await vi.waitFor(() => {
        expect(emitted).toHaveLength(2)
      })
      expect(emitted[1]).toMatchObject({
        context: { bot: { id: 'bot-1', name: 'Renamed Bot' } }
      })
    } finally {
      stop()
    }
  })
})
