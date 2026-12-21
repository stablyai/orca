import { describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { AgentHookWriteTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  publishAgentHookResult,
  readAgentHookInstallFailures,
  setAgentHookRow
} from './agent-hook-enable-result'

vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] }
}))

// Derives each save from whatever is current when it lands, like the profile store's serialized flush.
function profile(initial: Partial<GlobalSettings>) {
  let settings: GlobalSettings = { ...getDefaultSettings('/home/qa'), ...initial }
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

const admitted = (selectedHookIds: AgentHookWriteTarget[]): Partial<GlobalSettings> => ({
  agentStatusHooksEnabled: true,
  agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds }
})

describe('setAgentHookRow', () => {
  it('merges row edits from windows that saw the same old selection', async () => {
    const { store, saved } = profile(admitted(['pi']))
    await Promise.all([
      setAgentHookRow(store, { agent: 'opencode', enabled: true }),
      setAgentHookRow(store, { agent: 'omp', enabled: true })
    ])
    expect(saved()).toMatchObject({
      agentStatusHooksEnabled: true,
      agentHookAdmission: { version: 3, selectedHookIds: ['pi', 'opencode', 'omp'] }
    })
  })

  it('keeps the switch on when the last row is turned off', async () => {
    const { store, saved } = profile(admitted(['pi']))
    await setAgentHookRow(store, { agent: 'pi', enabled: false })
    expect(saved()).toMatchObject({
      agentStatusHooksEnabled: true,
      agentHookAdmission: { version: 3, selectedHookIds: [] }
    })
  })

  it('never writes a saved profile', async () => {
    const { store, saved, writes } = profile({ agentStatusHooksEnabled: true })
    await expect(setAgentHookRow(store, { agent: 'pi', enabled: false })).rejects.toThrow()
    expect(writes()).toBe(0)
    expect(saved().agentHookAdmission).toBeUndefined()
  })

  it('Try again never turns back on an agent switched off before it lands', async () => {
    const { store, saved } = profile(admitted(['pi']))
    await Promise.all([
      setAgentHookRow(store, { agent: 'pi', enabled: false }),
      setAgentHookRow(store, { agent: 'pi', enabled: true, retry: true })
    ])
    expect(saved().agentHookAdmission).toMatchObject({ selectedHookIds: [] })
  })
})

describe('agent hook install failures', () => {
  it('keeps the latest outcome per agent, only while the agent stays on', async () => {
    const { store } = profile(admitted(['codex']))
    const failed: AgentHookInstallStatus = {
      agent: 'codex',
      state: 'error',
      configPath: '/qa/.codex/hooks.json',
      managedHooksPresent: false,
      detail: 'Could not parse hooks.json'
    }
    publishAgentHookResult(store, [failed])
    expect(readAgentHookInstallFailures(store)).toEqual([failed])
    publishAgentHookResult(store, [{ ...failed, state: 'installed', detail: null }])
    expect(readAgentHookInstallFailures(store)).toEqual([])
    publishAgentHookResult(store, [failed])
    await store.updateSettingsAndFlush(admitted([]))
    expect(readAgentHookInstallFailures(store)).toEqual([])
  })
})
