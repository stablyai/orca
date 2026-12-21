import { describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { setAgentHookRow } from './agent-hook-enable-result'

vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] }
}))

// Derives each save from whatever is current when it lands, like the profile store's serialized flush.
function profile(initial: Partial<GlobalSettings>) {
  let settings = initial as GlobalSettings
  let writes = 0
  const store = {
    getSettings: () => settings,
    updateSettingsAndFlush: async (
      updates: Partial<GlobalSettings>,
      options?: { deriveUpdates?: (current: GlobalSettings) => Partial<GlobalSettings> }
    ) => {
      await Promise.resolve()
      writes++
      settings = { ...settings, ...updates, ...options?.deriveUpdates?.(settings) }
      return settings
    }
  }
  return { store, saved: () => settings, writes: () => writes }
}

const admitted = (selectedHookIds: ('pi' | 'opencode' | 'omp')[]): Partial<GlobalSettings> => ({
  agentStatusHooksEnabled: true,
  agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds }
})

describe('setAgentHookRow', () => {
  it('merges row edits from windows that saw the same old selection', async () => {
    const { store, saved } = profile(admitted(['pi']))
    await Promise.all([
      setAgentHookRow(store, { agent: 'opencode', enabled: true }, 1),
      setAgentHookRow(store, { agent: 'omp', enabled: true }, 2)
    ])
    expect(saved()).toMatchObject({
      agentStatusHooksEnabled: true,
      agentHookAdmission: { version: 3, selectedHookIds: ['pi', 'opencode', 'omp'] }
    })
  })

  it('keeps the switch on when the last row is turned off', async () => {
    const { store, saved } = profile(admitted(['pi']))
    await setAgentHookRow(store, { agent: 'pi', enabled: false }, 1)
    expect(saved()).toMatchObject({
      agentStatusHooksEnabled: true,
      agentHookAdmission: { version: 3, selectedHookIds: [] }
    })
  })

  it('never writes a saved profile', async () => {
    const { store, saved, writes } = profile({ agentStatusHooksEnabled: true })
    await expect(setAgentHookRow(store, { agent: 'pi', enabled: false }, 1)).rejects.toThrow()
    expect(writes()).toBe(0)
    expect(saved()).toEqual({ agentStatusHooksEnabled: true })
  })
})
