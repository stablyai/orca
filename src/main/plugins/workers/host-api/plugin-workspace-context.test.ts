import { expect, it, vi } from 'vitest'
import type { PluginSurface } from '../../../../shared/plugins/frames/plugin-protocol'
import { executePluginHostCall } from './plugin-host-methods'
import { bindPluginHostServices } from './plugin-host-service-bindings'

// The service bundle also imports desktop storage, unused by a workspace read.
vi.mock('electron', () => ({ safeStorage: {} }))

it('only returns the directory to a worker that requested it, even when a frame shares its plugin', async () => {
  const services = bindPluginHostServices({
    pluginsDataDir: '',
    delegate: {
      resolveActiveWorktreeContext: async () => ({
        worktreeId: 'folder:docs',
        path: '/srv/docs',
        branch: '',
        displayName: 'Docs'
      }),
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false })
    }
  })
  const read = (surface: PluginSurface, params: unknown) =>
    executePluginHostCall({
      pluginId: 'example.notes',
      method: 'workspace.readContext',
      surface,
      params,
      services,
      grantedCapabilities: ['workspace:read']
    })
  const context = { workspaceId: 'folder:docs', branch: '', displayName: 'Docs', terminals: [] }
  expect(await read('worker', { includePath: true })).toEqual({
    ok: true,
    value: { ...context, path: '/srv/docs' }
  })
  expect(await read('worker', {})).toEqual({ ok: true, value: context })
  expect(await read('panel', {})).toEqual({ ok: true, value: context })
  expect(await read('panel', { includePath: true })).toMatchObject({
    ok: false,
    code: 'invalid_params'
  })
  expect(await read('editor', { includePath: true })).toMatchObject({
    ok: false,
    code: 'invalid_params'
  })
})
