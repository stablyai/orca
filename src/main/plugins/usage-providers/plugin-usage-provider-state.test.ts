import { describe, expect, it, vi } from 'vitest'
import { PluginUsageProviderState } from './plugin-usage-provider-state'
import { PLUGIN_USAGE_PROVIDER_HANDLERS } from '../workers/host-api/plugin-host-usage-provider-method-bindings'
import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'
import type { PluginHostServices } from '../workers/host-api/plugin-host-method-bindings'

describe('PluginUsageProviderState and usageProvider.update handler', () => {
  it('merges readings, clears prior error on ok, and prunes stale plugin revisions', () => {
    const state = new PluginUsageProviderState()
    const listener = vi.fn()
    const unsubscribe = state.onChanged(listener)

    state.update('local.opendesign-usage', 'rev-1', 'opendesign', {
      status: 'error',
      error: 'Network failed',
      failureKind: 'network',
      windows: []
    })
    expect(state.snapshot()['local.opendesign-usage']?.opendesign).toMatchObject({
      status: 'error',
      error: 'Network failed',
      failureKind: 'network',
      windows: []
    })

    state.update('local.opendesign-usage', 'rev-1', 'opendesign', {
      status: 'ok',
      windows: [
        { label: '5h', usedPercent: 25, windowMinutes: 300, resetsAt: 1_765_000_060_000 },
        { label: '7d', usedPercent: 100, windowMinutes: 10_080, resetsAt: 1_765_100_000_000 }
      ],
      updatedAt: 1_765_000_000_000
    })
    expect(state.snapshot()['local.opendesign-usage']?.opendesign).toMatchObject({
      status: 'ok',
      error: null,
      failureKind: null
    })

    state.prune((pluginKey) => (pluginKey === 'local.opendesign-usage' ? 'rev-2' : null))
    expect(state.snapshot()).toEqual({})
    expect(listener).toHaveBeenCalledTimes(3)
    unsubscribe()
  })

  it('validates declared provider ids and rejects undeclared providers or missing host support', async () => {
    const state = new PluginUsageProviderState()
    const handler = PLUGIN_USAGE_PROVIDER_HANDLERS['usageProvider.update']
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the usage-provider service this handler reads.
    const services = {
      usageProviders: {
        update: (
          pluginKey: string,
          providerId: string,
          patch: Parameters<PluginUsageProviderState['update']>[3]
        ) => {
          if (providerId !== 'opendesign') {
            return false
          }
          state.update(pluginKey, 'rev-1', providerId, patch)
          return true
        }
      }
    } as unknown as PluginHostServices
    const scope = { assertActive: () => {}, pluginName: 'OpenDesign Usage' }

    const okPrepared = handler.prepare({
      id: 'opendesign',
      status: 'ok',
      windows: [{ label: '5h', usedPercent: 0, windowMinutes: 300, resetsAt: 1_765_000_120_000 }]
    })
    expect(okPrepared.ok).toBe(true)
    if (!okPrepared.ok) {
      return
    }
    const result = await okPrepared.execute({
      pluginId: 'local.opendesign-usage',
      surface: 'worker',
      services,
      scope
    })
    expect(result).toEqual({ value: { ok: true } })
    expect(state.snapshot()['local.opendesign-usage']?.opendesign?.status).toBe('ok')

    const undeclaredPrepared = handler.prepare({ id: 'undeclared', status: 'ok' })
    expect(undeclaredPrepared.ok).toBe(true)
    if (undeclaredPrepared.ok) {
      await expect(
        undeclaredPrepared.execute({
          pluginId: 'local.opendesign-usage',
          surface: 'worker',
          services,
          scope
        })
      ).rejects.toThrow(PluginHostCallError)
    }

    const noRosterPrepared = handler.prepare({ id: 'opendesign', status: 'ok' })
    expect(noRosterPrepared.ok).toBe(true)
    if (noRosterPrepared.ok) {
      await expect(
        noRosterPrepared.execute({
          pluginId: 'local.opendesign-usage',
          surface: 'worker',
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the usage-provider service this handler reads.
          services: { usageProviders: null } as unknown as PluginHostServices,
          scope
        })
      ).rejects.toThrow(/no usage provider roster/)
    }
  })
})
