import { describe, expect, it, vi } from 'vitest'
import type { Store } from '../../persistence/loading-store/store'
import type { PluginService } from '../plugin-service'
import { applyPluginConsent, applyPluginEnablement } from './plugin-enablement'

describe('plugin choices in safe mode', () => {
  // Why: safe mode is read once per process, from the launch env, on first use.
  vi.stubEnv('ORCA_SAFE_MODE', '1')
  const updateSettings = vi.fn()
  const store = { getSettings: () => ({}), updateSettings } as unknown as Store
  const pluginService = { findValidPlugin: vi.fn() } as unknown as PluginService

  it('refuses to turn a plugin on or off and writes nothing', async () => {
    for (const enabled of [true, false]) {
      await expect(
        applyPluginEnablement({ store, pluginService, pluginKey: 'acme.theme', enabled })
      ).rejects.toThrow(/safe mode/)
    }
    await expect(
      applyPluginConsent({
        store,
        pluginService,
        pluginKey: 'acme.theme',
        reviewedFingerprint: 'f',
        decision: 'approve'
      })
    ).rejects.toThrow(/safe mode/)
    expect(updateSettings).not.toHaveBeenCalled()
    expect(pluginService.findValidPlugin).not.toHaveBeenCalled()
  })
})
