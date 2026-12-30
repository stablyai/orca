import { expect, it, vi } from 'vitest'
import type { PluginHostServices } from './plugin-host-method-bindings'
import { executePluginHostCall } from './plugin-host-methods'

const workspaceId = 'identity:wt2:runtime%3Awsl%253Aorca-lab:cancelled-instance'

function services(
  waitForWslHostWorkspace: NonNullable<PluginHostServices['renderer']>['waitForWslHostWorkspace'],
  openWslHostWorkspace: NonNullable<PluginHostServices['renderer']>['openWslHostWorkspace']
): PluginHostServices {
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
      openWslHostWorkspace
    }
  }
}

it('does not open a WSL workspace after its call is cancelled while waiting for the catalog', async () => {
  const waiting = Promise.withResolvers<void>()
  const listed = Promise.withResolvers<void>()
  const opened = vi.fn(async () => {})
  const controller = new AbortController()
  const call = executePluginHostCall({
    pluginId: 'acme.issues',
    method: 'workspace.open',
    params: { workspaceId },
    surface: 'worker',
    grantedCapabilities: ['workspace:write'],
    services: services(async () => {
      waiting.resolve()
      await listed.promise
    }, opened),
    scope: { assertActive: () => {}, signal: controller.signal },
    audit: { record: async () => {} }
  })

  await waiting.promise
  controller.abort(new DOMException('The plugin call was cancelled.', 'AbortError'))
  listed.resolve()

  await expect(call).resolves.toMatchObject({ ok: false })
  expect(opened).not.toHaveBeenCalled()
})

it('rejects an empty runtime host id before listing or mutating any host', async () => {
  const runtimeRpc = vi.fn(async () => ({ repos: [] }))
  const pairedEffect = vi.fn(async () => ({}))
  const outcome = await executePluginHostCall({
    pluginId: 'acme.issues',
    method: 'workspace.create',
    params: { projectId: 'project', hostId: 'runtime:', name: 'invalid' },
    surface: 'worker',
    grantedCapabilities: ['workspace:create'],
    services: {
      ...services(
        async () => {},
        async () => {}
      ),
      runtimeRpc,
      pairedRuntimes: {
        list: async () => [],
        call: async () => ({ repos: [] }),
        effect: pairedEffect
      }
    },
    audit: { record: async () => {} }
  })

  expect(outcome).toEqual({
    ok: false,
    code: 'invalid_params',
    error: 'hostId must be the value project.list gives'
  })
  expect(runtimeRpc).not.toHaveBeenCalled()
  expect(pairedEffect).not.toHaveBeenCalled()
})
