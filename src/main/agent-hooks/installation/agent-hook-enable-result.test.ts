import { describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Store } from '../../persistence/loading-store/store'
import { setAgentHookRow } from './agent-hook-enable-result'

vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] }
}))

type Saved = Partial<GlobalSettings>

// Applies each save to whatever is current when it lands, like the profile store's serialized flush.
function profile(initial: Saved): { store: Store; saved: () => Saved; writes: () => number } {
  let settings = initial
  let writes = 0
  const fake = {
    getSettings: () => settings,
    updateSettingsAndFlush: async (
      updates: Saved,
      options?: { shouldUpdate?: (current: Saved) => boolean }
    ) => {
      await Promise.resolve()
      if (options?.shouldUpdate && !options.shouldUpdate(settings)) {
        return settings
      }
      writes++
      settings = { ...settings, ...updates }
      return settings
    }
  }
  return { store: fake as unknown as Store, saved: () => settings, writes: () => writes }
}

const admitted = (selectedHookIds: string[]): Saved => ({
  agentStatusHooksEnabled: true,
  agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: selectedHookIds as never }
})

describe('setAgentHookRow', () => {
  it('merges row edits from windows that saw the same old selection', async () => {
    const { store, saved } = profile(admitted(['pi']))
    await Promise.all([
      setAgentHookRow(store, { agent: 'opencode', enabled: true }, 1),
      setAgentHookRow(store, { agent: 'omp', enabled: true }, 2)
    ])
    expect(saved().agentStatusHooksEnabled).toBe(true)
    expect(
      new Set(
        saved().agentHookAdmission?.version === 3 ? saved().agentHookAdmission.selectedHookIds : []
      )
    ).toEqual(new Set(['pi', 'opencode', 'omp']))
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
