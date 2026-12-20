import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PLUGIN_HOST_API,
  PLUGIN_HOST_API_MINOR
} from '../../../../shared/plugins/workers/plugin-host-api'
import { PLUGIN_HOST_API_MINOR_SINCE } from '../../../../shared/plugins/workers/plugin-host-api-releases'
import { createMockHost } from '../../../../shared/plugins/declarative/testing/testing-host'
import {
  getPluginHostRendererActions,
  setPluginHostRendererRequest
} from '../../view/plugin-host-renderer-actions'
import { pluginViewReplySchema } from '../../view/plugin-view-reply-schema'
import type { PluginHostServices } from './plugin-host-method-bindings'
import { executePluginHostCall } from './plugin-host-methods'

function createServices(
  closeFile: (worktreeId: string, relativePath: string, mode?: 'edit' | 'diff') => Promise<boolean>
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
    settings: {
      getAll: () => ({}),
      set: () => ({ ok: true })
    },
    renderer: {
      openFile: vi.fn(async () => {}),
      closeFile,
      runAction: vi.fn(async () => {}),
      openFolderWorkspace: vi.fn(async () => {})
    }
  }
}

describe('editor.close host API', () => {
  it('bumps Host API minor to 11 with release floor 1.4.261', () => {
    expect(PLUGIN_HOST_API_MINOR).toBe(11)
    expect(PLUGIN_HOST_API_MINOR_SINCE[11]).toBe('1.4.261')
    expect(PLUGIN_HOST_API['editor.close'].since).toBe(11)
  })

  it('validates params: rejects path traversal, accepts optional mode, rejects unknown mode', () => {
    const schema = PLUGIN_HOST_API['editor.close'].params
    expect(schema.safeParse({ workspaceId: 'ws-1', path: 'src/App.tsx' }).success).toBe(true)
    expect(
      schema.safeParse({ workspaceId: 'ws-1', path: 'src/App.tsx', mode: 'diff' }).success
    ).toBe(true)
    expect(
      schema.safeParse({ workspaceId: 'ws-1', path: 'src/App.tsx', mode: 'edit' }).success
    ).toBe(true)
    expect(schema.safeParse({ workspaceId: 'ws-1', path: '../escape.ts' }).success).toBe(false)
    expect(schema.safeParse({ workspaceId: 'ws-1', path: '/etc/passwd' }).success).toBe(false)
    expect(
      schema.safeParse({ workspaceId: 'ws-1', path: 'src/App.tsx', mode: 'preview' }).success
    ).toBe(false)
  })

  it('requires workspace:write capability and worker surface', async () => {
    const closeFile = vi.fn(async () => true)
    const audit = { record: vi.fn(async () => {}) }
    const services = createServices(closeFile)

    const denied = await executePluginHostCall({
      pluginId: 'acme.demo',
      method: 'editor.close',
      params: { workspaceId: 'ws-1', path: 'src/App.tsx' },
      surface: 'worker',
      grantedCapabilities: ['workspace:read'],
      services,
      audit
    })
    expect(denied).toMatchObject({ ok: false, code: 'capability_denied' })

    const wrongSurface = await executePluginHostCall({
      pluginId: 'acme.demo',
      method: 'editor.close',
      params: { workspaceId: 'ws-1', path: 'src/App.tsx' },
      surface: 'panel',
      grantedCapabilities: ['workspace:write'],
      services,
      audit
    })
    expect(wrongSurface).toMatchObject({ ok: false, code: 'not_permitted' })
    expect(closeFile).not.toHaveBeenCalled()
  })

  it('delegates to renderer.closeFile and returns { closed }', async () => {
    const closeFile = vi.fn(async () => true)
    const audit = { record: vi.fn(async () => {}) }
    const services = createServices(closeFile)

    const outcome = await executePluginHostCall({
      pluginId: 'acme.demo',
      method: 'editor.close',
      params: { workspaceId: 'ws-1', path: 'src/App.tsx', mode: 'diff' },
      surface: 'worker',
      grantedCapabilities: ['workspace:write'],
      services,
      audit
    })

    expect(outcome).toEqual({ ok: true, value: { closed: true } })
    expect(closeFile).toHaveBeenCalledWith('ws-1', 'src/App.tsx', 'diff')
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'editor.close',
        summary: 'workspace=ws-1 mode=diff',
        outcome: 'ok'
      })
    )
  })

  it('returns { closed: false } when renderer reports no matching tab', async () => {
    const closeFile = vi.fn(async () => false)
    const audit = { record: vi.fn(async () => {}) }
    const services = createServices(closeFile)

    const outcome = await executePluginHostCall({
      pluginId: 'acme.demo',
      method: 'editor.close',
      params: { workspaceId: 'ws-1', path: 'src/missing.tsx' },
      surface: 'worker',
      grantedCapabilities: ['workspace:write'],
      services,
      audit
    })

    expect(outcome).toEqual({ ok: true, value: { closed: false } })
    expect(closeFile).toHaveBeenCalledWith('ws-1', 'src/missing.tsx', undefined)
  })

  it('defaults to { closed: true } in testing-host mock', async () => {
    const mock = createMockHost({}, ['workspace:write'])
    const result = await mock.worker.call('editor.close', {
      workspaceId: 'ws-1',
      path: 'src/App.tsx'
    })
    expect(result).toEqual({ closed: true })
  })
})

describe('pluginViewReplySchema close-file preservation', () => {
  afterEach(() => {
    setPluginHostRendererRequest(null)
  })

  it('preserves closed: true and closed: false when parsing ok replies', () => {
    expect(pluginViewReplySchema.parse({ requestId: 'req-1', ok: true, closed: true })).toEqual({
      requestId: 'req-1',
      ok: true,
      closed: true
    })
    expect(pluginViewReplySchema.parse({ requestId: 'req-2', ok: true, closed: false })).toEqual({
      requestId: 'req-2',
      ok: true,
      closed: false
    })
  })

  it('routes getPluginHostRendererActions().closeFile through pluginViewReplySchema.parse', async () => {
    let closedReply = true
    setPluginHostRendererRequest(async () =>
      pluginViewReplySchema.parse({
        requestId: 'req-close',
        ok: true,
        closed: closedReply
      })
    )
    const actions = getPluginHostRendererActions()
    expect(actions).not.toBeNull()
    await expect(actions!.closeFile('ws-1', 'src/App.tsx')).resolves.toBe(true)

    closedReply = false
    await expect(actions!.closeFile('ws-1', 'src/missing.tsx', 'diff')).resolves.toBe(false)
  })
})
