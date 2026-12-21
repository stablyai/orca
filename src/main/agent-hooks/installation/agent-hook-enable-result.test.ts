import { describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { AgentHookWriteTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { readAgentHookInstallFailures, setAgentHookRow } from './agent-hook-enable-result'
import { saveAgentHookEdit } from './agent-hook-settings-transition'
import { installManagedAgentHooks, removeManagedAgentHooks } from './managed-agent-hook-controls'

vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('./managed-agent-hook-controls', () => ({
  applyAgentStatusHooksEnabled: vi.fn(async () => []),
  installManagedAgentHooks: vi.fn(async () => []),
  removeManagedAgentHooks: vi.fn(async () => [])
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
  const failed: AgentHookInstallStatus = {
    agent: 'codex',
    state: 'error',
    configPath: '/qa/.codex/hooks.json',
    managedHooksPresent: false,
    detail: 'Could not parse hooks.json'
  }
  const outcome = (status: Partial<AgentHookInstallStatus>) => [{ ...failed, ...status }]

  it('keeps a failed install through a skip and retries it when the default switches to CLI', async () => {
    const { store } = profile({ ...admitted(['codex']), agentDefaultSurface: 'chat' })
    vi.mocked(installManagedAgentHooks).mockResolvedValueOnce([failed])
    await setAgentHookRow(store, { agent: 'codex', enabled: true })
    expect(readAgentHookInstallFailures(store)).toEqual([failed])
    vi.mocked(installManagedAgentHooks).mockResolvedValueOnce(
      outcome({ state: 'skipped', skipReason: 'cli_presence_unknown', detail: null })
    )
    await setAgentHookRow(store, { agent: 'codex', enabled: true, retry: true })
    expect(readAgentHookInstallFailures(store)).toEqual([failed])
    vi.mocked(installManagedAgentHooks).mockClear()
    vi.mocked(installManagedAgentHooks).mockResolvedValueOnce(
      outcome({ state: 'installed', detail: null })
    )
    await (
      await saveAgentHookEdit(store, { agentDefaultSurface: 'terminal' })
    ).hookResult
    expect(vi.mocked(installManagedAgentHooks).mock.calls[0]?.[1]?.agents).toContain('codex')
    expect(readAgentHookInstallFailures(store)).toEqual([])
  })

  it('retries a failed install for the implicit all-agent selection when the default switches to CLI', async () => {
    const { store, saved } = profile({
      agentStatusHooksEnabled: true,
      agentHookAdmission: { version: 3, phase: 'settled' },
      agentDefaultSurface: 'chat'
    })
    vi.mocked(installManagedAgentHooks).mockResolvedValueOnce([failed])
    await setAgentHookRow(store, { agent: 'codex', enabled: true })
    expect(readAgentHookInstallFailures(store)).toEqual([failed])
    vi.mocked(installManagedAgentHooks).mockClear()
    vi.mocked(installManagedAgentHooks).mockResolvedValueOnce(
      outcome({ state: 'installed', detail: null })
    )
    await (
      await saveAgentHookEdit(store, { agentDefaultSurface: 'terminal' })
    ).hookResult
    expect(vi.mocked(installManagedAgentHooks).mock.calls[0]?.[1]?.agents).toEqual(['codex'])
    expect(saved().agentHookAdmission).toEqual({ version: 3, phase: 'settled' })
    expect(readAgentHookInstallFailures(store)).toEqual([])
  })

  it('keeps a failed removal while the agent is off and retries it on the next turn-off', async () => {
    const { store } = profile(admitted(['codex']))
    vi.mocked(removeManagedAgentHooks).mockResolvedValueOnce([failed])
    await setAgentHookRow(store, { agent: 'codex', enabled: false })
    expect(readAgentHookInstallFailures(store)).toEqual([failed])
    vi.mocked(removeManagedAgentHooks).mockResolvedValueOnce(
      outcome({ state: 'not_installed', detail: null })
    )
    await setAgentHookRow(store, { agent: 'codex', enabled: false })
    expect(removeManagedAgentHooks).toHaveBeenCalledTimes(2)
    expect(readAgentHookInstallFailures(store)).toEqual([])
  })
})
