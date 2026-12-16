// @orca-isolated-worker -- stubs ORCA_SAFE_MODE; safe mode is cached per module instance.
import { describe, expect, it, vi } from 'vitest'
import type { Store } from '../../persistence/loading-store/store'
import {
  assertPluginSystemEnabled,
  unloadPluginDevFolder,
  type PluginDevFolderService
} from '../development/plugin-dev-folders'
import { assertPluginSystemEnabled as assertDevPluginSystemEnabled } from '../development/plugin-dev-event-emit'
import type { PluginService } from '../plugin-service'
import { applyPluginConsent, applyPluginEnablement } from './plugin-enablement'

describe('plugin choices in safe mode', () => {
  // Why: safe mode is read once per process, from the launch env, on first use.
  vi.stubEnv('ORCA_SAFE_MODE', '1')
  const updateSettings = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the safe-mode guard throws before any store method is read
  const store = { getSettings: () => ({}), updateSettings } as unknown as Store
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the safe-mode guard throws before the service is used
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

  it('refuses to unload a development folder and keeps the saved paths', async () => {
    const setDevPluginPaths = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unload reads only these members
    const service = {
      options: { getDevPluginPaths: () => ['/dev/acme'] },
      getDiscovered: () => [],
      refresh: vi.fn(async () => undefined)
    } as unknown as PluginDevFolderService
    await expect(
      unloadPluginDevFolder({
        service,
        writes: { setDevPluginPaths },
        target: { path: '/dev/acme' }
      })
    ).rejects.toThrow(/safe mode/)
    expect(setDevPluginPaths).not.toHaveBeenCalled()
  })

  it('refuses plugin CLI writes such as install and names safe mode', () => {
    const service = { options: { isPluginSystemEnabled: () => false } }
    for (const assertEnabled of [assertPluginSystemEnabled, assertDevPluginSystemEnabled]) {
      expect(() => assertEnabled(service)).toThrow(/safe mode/)
    }
  })
})
