import { expect, it } from 'vitest'
import { bindPluginHostServices } from '../workers/host-api/plugin-host-service-bindings'
import { createPluginServiceHostCall } from './plugin-service-host-call'

const plugin = 'test.catalog'
const workspaceId = 'fixture-worktree'

function catalogFixture(options: { modelCatalog?: unknown; modelCatalogError?: boolean } = {}) {
  const calls: { method: string; params: unknown }[] = []
  const services = bindPluginHostServices({
    pluginsDataDir: '',
    delegate: {
      callRuntime: async (method, params) => {
        calls.push({ method, params })
        if (method === 'worktree.show') {
          return { worktree: { id: workspaceId, hostId: 'local' } }
        }
        if (method === 'preflight.installedAgents') {
          return {
            agents: ['claude', 'codex', 'pi', 'muse'],
            settings: { disabledTuiAgents: ['pi'], defaultTuiAgent: 'codex' }
          }
        }
        if (method === 'preflight.agentModels') {
          if (options.modelCatalogError) {
            throw new Error('catalog unavailable')
          }
          return (
            options.modelCatalog ?? {
              origin: 'probe',
              fetchedAt: 1,
              models: [
                {
                  id: 'live-model',
                  label: 'Live model',
                  isDefault: true,
                  efforts: [{ value: 'low', label: 'Low' }]
                }
              ]
            }
          )
        }
        throw new Error(`unexpected runtime method ${method}`)
      },
      resolveActiveWorktreeContext: async () => null,
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false })
    }
  })
  const hostCall = createPluginServiceHostCall(() => ({
    grantedCapabilities: ['agent:read'],
    services,
    audit: { record: async () => undefined },
    scope: { assertActive: () => {} }
  }))
  return { calls, hostCall }
}

it('lists enabled installed agents with launch capabilities', async () => {
  const { calls, hostCall } = catalogFixture()
  const outcome = await hostCall(plugin, 'agents.catalog', { workspaceId }, 'worker')

  expect(outcome).toMatchObject({ ok: true })
  const value = outcome.ok ? outcome.value : null
  expect(value).toMatchObject({
    agents: [
      {
        id: 'claude',
        name: 'Claude',
        default: false,
        launch: {
          surfaces: ['chat', 'terminal'],
          model: 'both',
          effort: true,
          modelCatalog: 'dynamic'
        }
      },
      {
        id: 'codex',
        name: 'Codex',
        default: true,
        launch: {
          surfaces: ['chat', 'terminal'],
          model: 'both',
          effort: true,
          modelCatalog: 'dynamic'
        }
      },
      {
        id: 'muse',
        name: 'Muse',
        default: false,
        launch: { surfaces: ['terminal'], model: 'terminal', effort: true, modelCatalog: 'none' }
      }
    ]
  })
  expect(calls).toEqual([
    {
      method: 'worktree.show',
      params: { worktree: `id:${workspaceId}`, matchFolderWorkspaces: true }
    },
    {
      method: 'preflight.installedAgents',
      params: { worktreeId: workspaceId, worktreeHostId: 'local' }
    }
  ])
})

it('lists provider models and launch efforts for a workspace agent', async () => {
  const { hostCall } = catalogFixture()
  const outcome = await hostCall(
    plugin,
    'agents.models',
    { workspaceId, agent: 'claude' },
    'worker'
  )

  expect(outcome).toMatchObject({ ok: true })
  expect(outcome.ok ? outcome.value : null).toEqual({
    agent: 'claude',
    status: 'listed',
    models: [
      {
        id: 'live-model',
        label: 'Live model',
        isDefault: true,
        efforts: [{ value: 'low', label: 'Low' }]
      }
    ],
    truncated: false
  })
})

it('includes chat-only efforts when the chat surface is requested', async () => {
  const { hostCall } = catalogFixture({
    modelCatalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: [
        {
          id: 'live-model',
          label: 'Live model',
          isDefault: true,
          efforts: [{ value: 'low', label: 'Low' }],
          chatEfforts: [{ value: 'max', label: 'Max' }]
        }
      ]
    }
  })
  const outcome = await hostCall(
    plugin,
    'agents.models',
    { workspaceId, agent: 'claude', surface: 'chat' },
    'worker'
  )

  expect(outcome).toMatchObject({ ok: true })
  expect(outcome.ok ? outcome.value : null).toMatchObject({
    models: [
      {
        id: 'live-model',
        efforts: [
          { value: 'low', label: 'Low' },
          { value: 'max', label: 'Max' }
        ]
      }
    ]
  })
})

it('falls back to built-in model rows when provider discovery is unavailable', async () => {
  const { hostCall } = catalogFixture({ modelCatalogError: true })
  const outcome = await hostCall(
    plugin,
    'agents.models',
    { workspaceId, agent: 'claude' },
    'worker'
  )

  expect(outcome).toMatchObject({ ok: true })
  expect(outcome.ok ? outcome.value : null).toMatchObject({
    agent: 'claude',
    status: 'builtin',
    truncated: false,
    models: expect.arrayContaining([
      expect.objectContaining({
        id: 'sonnet',
        isDefault: true,
        efforts: expect.arrayContaining([expect.objectContaining({ value: 'high' })])
      })
    ])
  })
})
