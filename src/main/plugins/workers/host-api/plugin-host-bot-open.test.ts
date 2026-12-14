import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getPluginHostRendererActions,
  setPluginHostRendererRequest
} from '../../view/plugin-host-renderer-actions'
import { pluginHostCallRevoked } from './plugin-host-call-scope'
import {
  PLUGIN_HOST_API,
  PLUGIN_HOST_API_MINOR,
  pluginHostMethodsFor
} from '../../../../shared/plugins/workers/plugin-host-api'
import { PLUGIN_HOST_API_1_11_SINCE } from '../../../../shared/plugins/workers/plugin-host-api-1-11'
import { pluginHostMethodRelease } from '../../../../shared/plugins/workers/plugin-host-api-releases'
import { executePluginHostCall } from './plugin-host-methods'
import type { PluginHostServices } from './plugin-host-method-bindings'

const PLUGIN_ID = 'stably.test-plugin'

function makeAudit() {
  return { record: vi.fn(async () => undefined) }
}

function makeServices(overrides: Partial<PluginHostServices>): PluginHostServices {
  return {
    resolveActiveWorktreeContext: async () => null,
    listWorktreeTerminals: async () => [],
    listAgentStatuses: () => [],
    sendTerminalText: async () => ({ accepted: false }),
    dispatchPluginNotification: async () => ({ delivered: false }),
    storage: {
      get: () => undefined,
      set: () => ({ ok: true }),
      delete: () => undefined,
      keys: () => []
    },
    secrets: {
      get: () => ({ ok: true, value: null }),
      set: () => ({ ok: true }),
      delete: () => undefined,
      protection: () => 'unavailable'
    },
    settings: {
      getAll: () => ({}),
      set: () => ({ ok: true })
    },
    ...overrides
  }
}

describe('host API 1.11 bot.open and workspace.open({ hostId })', () => {
  afterEach(() => {
    setPluginHostRendererRequest(null)
  })

  it('exposes bot.open and workspace.open({ hostId }) as host API 1.11', () => {
    expect(PLUGIN_HOST_API_MINOR).toBe(11)
    expect(pluginHostMethodsFor('worker', false)).toContain('bot.open')
    expect(pluginHostMethodRelease(PLUGIN_HOST_API['bot.open'], 'worker')).toBe(
      PLUGIN_HOST_API_1_11_SINCE
    )
    expect(PLUGIN_HOST_API['workspace.open'].paramsSince).toEqual({ hostId: 11 })
  })

  it('enforces capability, surface and strict params, and maps host_not_found to unavailable', async () => {
    const requests: unknown[] = []
    setPluginHostRendererRequest(async (body) => {
      requests.push(body)
      if (body.kind === 'open-bot' && body.hostId === 'runtime:missing') {
        return { requestId: 'req-1', ok: false, code: 'host_not_found', message: 'missing host' }
      }
      if (body.kind === 'open-bot' && body.botId === 'ambig') {
        return { requestId: 'req-2', ok: false, code: 'ambiguous_bot', message: 'two hosts' }
      }
      return { requestId: 'req-ok', ok: true }
    })
    const renderer = getPluginHostRendererActions()
    expect(renderer).not.toBeNull()
    const services = makeServices({ renderer })
    const audit = makeAudit()

    await expect(
      executePluginHostCall({
        pluginId: PLUGIN_ID,
        method: 'bot.open',
        params: { botId: 'bot-1' },
        surface: 'panel',
        grantedCapabilities: ['workspace:write'],
        services,
        audit
      })
    ).resolves.toMatchObject({ ok: false, code: 'not_permitted' })

    await expect(
      executePluginHostCall({
        pluginId: PLUGIN_ID,
        method: 'bot.open',
        params: { botId: 'bot-1' },
        surface: 'worker',
        grantedCapabilities: ['workspace:read'],
        services,
        audit
      })
    ).resolves.toMatchObject({ ok: false, code: 'capability_denied' })

    await expect(
      executePluginHostCall({
        pluginId: PLUGIN_ID,
        method: 'bot.open',
        params: { botId: 'bot-1', extra: true },
        surface: 'worker',
        grantedCapabilities: ['workspace:write'],
        services,
        audit
      })
    ).resolves.toMatchObject({ ok: false, code: 'invalid_params' })

    await expect(
      executePluginHostCall({
        pluginId: PLUGIN_ID,
        method: 'bot.open',
        params: { botId: 'bot-1', hostId: 'runtime:missing' },
        surface: 'worker',
        grantedCapabilities: ['workspace:write'],
        services,
        audit
      })
    ).resolves.toMatchObject({ ok: false, code: 'unavailable' })

    await expect(
      executePluginHostCall({
        pluginId: PLUGIN_ID,
        method: 'bot.open',
        params: { botId: 'ambig' },
        surface: 'worker',
        grantedCapabilities: ['workspace:write'],
        services,
        audit
      })
    ).resolves.toMatchObject({ ok: false, code: 'action_failed' })

    await expect(
      executePluginHostCall({
        pluginId: PLUGIN_ID,
        method: 'bot.open',
        params: { botId: 'bot-1', hostId: 'runtime:homelab' },
        surface: 'worker',
        grantedCapabilities: ['workspace:write'],
        services,
        audit
      })
    ).resolves.toEqual({ ok: true, value: { opened: true } })

    expect(requests.at(-1)).toEqual({
      kind: 'open-bot',
      botId: 'bot-1',
      hostId: 'runtime:homelab'
    })
  })

  it('forwards the call scope so the window rechecks approval and stops when its caller cancels', async () => {
    const controller = new AbortController()
    const seen: { assertActive?: () => void; signal?: AbortSignal }[] = []
    setPluginHostRendererRequest(async (_body, options) => {
      seen.push(options ?? {})
      return { requestId: 'req-scope', ok: true }
    })
    const services = makeServices({ renderer: getPluginHostRendererActions() })
    const assertActive = vi.fn()
    const audit = makeAudit()

    await expect(
      executePluginHostCall({
        pluginId: PLUGIN_ID,
        method: 'bot.open',
        params: { botId: 'bot-1' },
        surface: 'worker',
        grantedCapabilities: ['workspace:write'],
        services,
        scope: { assertActive, signal: controller.signal },
        audit
      })
    ).resolves.toEqual({ ok: true, value: { opened: true } })

    expect(seen).toHaveLength(1)
    expect(seen[0]?.signal).toBe(controller.signal)
    seen[0]?.assertActive?.()
    // Admission, the dispatch, ask's post-reply recheck, and this direct forwarded call.
    expect(assertActive).toHaveBeenCalledTimes(4)
  })

  it('forwards the call scope for workspace.open({ hostId }) and stops when its caller cancels', async () => {
    const controller = new AbortController()
    controller.abort()
    const seen: { assertActive?: () => void; signal?: AbortSignal }[] = []
    setPluginHostRendererRequest(async (_body, options) => {
      seen.push(options ?? {})
      return { requestId: 'req-ws-scope', ok: true }
    })
    const services = makeServices({ renderer: getPluginHostRendererActions() })
    const assertActive = vi.fn()
    const result = await executePluginHostCall({
      pluginId: PLUGIN_ID,
      method: 'workspace.open',
      params: { workspaceId: 'wt-remote', hostId: 'runtime:homelab' },
      surface: 'worker',
      grantedCapabilities: ['workspace:write'],
      services,
      scope: { assertActive, signal: controller.signal },
      audit: makeAudit()
    })
    expect(result).toEqual({ ok: true, value: { opened: true } })
    expect(seen).toHaveLength(1)
    expect(seen[0]?.signal).toBe(controller.signal)
    seen[0]?.assertActive?.()
    expect(assertActive).toHaveBeenCalledTimes(4)
  })

  it('reports consent_required, not unavailable, when the plugin is revoked while the window works', async () => {
    let active = true
    setPluginHostRendererRequest(async () => {
      active = false
      return {
        requestId: 'req-revoked',
        ok: false,
        code: 'action_unavailable',
        message: 'the request expired'
      }
    })
    const services = makeServices({ renderer: getPluginHostRendererActions() })

    await expect(
      executePluginHostCall({
        pluginId: PLUGIN_ID,
        method: 'bot.open',
        params: { botId: 'bot-1' },
        surface: 'worker',
        grantedCapabilities: ['workspace:write'],
        services,
        scope: {
          assertActive: () => {
            if (!active) {
              throw pluginHostCallRevoked()
            }
          }
        },
        audit: makeAudit()
      })
    ).resolves.toMatchObject({ ok: false, code: 'consent_required' })
  })

  it('routes remote or host-scoped folder workspace.open to renderer.openWorkspace, and local worktree to runtime', async () => {
    const runtimeRpc = vi.fn(async () => ({}))
    const requests: unknown[] = []
    setPluginHostRendererRequest(async (body) => {
      requests.push(body)
      return { requestId: 'req-ws', ok: true }
    })
    const services = makeServices({
      renderer: getPluginHostRendererActions(),
      runtimeRpc
    })
    const audit = makeAudit()

    await expect(
      executePluginHostCall({
        pluginId: PLUGIN_ID,
        method: 'workspace.open',
        params: { workspaceId: 'wt-remote', hostId: 'runtime:homelab' },
        surface: 'worker',
        grantedCapabilities: ['workspace:write'],
        services,
        audit
      })
    ).resolves.toEqual({ ok: true, value: { opened: true } })

    await expect(
      executePluginHostCall({
        pluginId: PLUGIN_ID,
        method: 'workspace.open',
        params: { workspaceId: 'folder:f1', hostId: 'local' },
        surface: 'worker',
        grantedCapabilities: ['workspace:write'],
        services,
        audit
      })
    ).resolves.toEqual({ ok: true, value: { opened: true } })

    await expect(
      executePluginHostCall({
        pluginId: PLUGIN_ID,
        method: 'workspace.open',
        params: { workspaceId: 'wt-local', hostId: 'local' },
        surface: 'worker',
        grantedCapabilities: ['workspace:write'],
        services,
        audit
      })
    ).resolves.toEqual({ ok: true, value: { opened: true } })

    expect(requests).toEqual([
      { kind: 'open-workspace', workspaceId: 'wt-remote', hostId: 'runtime:homelab' },
      { kind: 'open-workspace', workspaceId: 'folder:f1', hostId: 'local' },
      { kind: 'open-workspace', workspaceId: 'wt-local', hostId: 'local' }
    ])
    // An explicit host, `local` included, is enforced by the host-aware window action; the runtime
    // selector alone would activate the same id on another host.
    expect(runtimeRpc).not.toHaveBeenCalled()
  })

  it('opens a local worktree through the runtime only when hostId is omitted', async () => {
    const runtimeRpc = vi.fn(async () => ({}))
    setPluginHostRendererRequest(async () => ({ requestId: 'req-ws', ok: true }))
    const services = makeServices({
      renderer: getPluginHostRendererActions(),
      runtimeRpc
    })
    const audit = makeAudit()

    await expect(
      executePluginHostCall({
        pluginId: PLUGIN_ID,
        method: 'workspace.open',
        params: { workspaceId: 'wt-local' },
        surface: 'worker',
        grantedCapabilities: ['workspace:write'],
        services,
        audit
      })
    ).resolves.toEqual({ ok: true, value: { opened: true } })

    expect(runtimeRpc).toHaveBeenCalledWith(
      'worktree.activate',
      { worktree: 'id:wt-local' },
      expect.any(Object)
    )
  })
})
