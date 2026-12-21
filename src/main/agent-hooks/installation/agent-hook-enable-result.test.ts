import { describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { AgentHookWriteTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { readAgentHookRows, setAgentHookRow } from './agent-hook-enable-result'
import {
  onAgentHookOutcomes,
  readAgentHookFailures,
  recordAgentHookOutcomes
} from './agent-hook-outcomes'
import { saveAgentHookEdit } from './agent-hook-settings-transition'
import {
  applyAgentStatusHooksEnabled,
  getManagedAgentHookStatuses,
  installManagedAgentHooks,
  removeManagedAgentHooks
} from './managed-agent-hook-controls'
import { reconcileStartupManagedAgentHooks } from './managed-agent-hook-startup'

vi.mock('electron', () => ({ app: { isPackaged: false } }))
// Codex stands in for every agent with a status reader; launch-only plugin agents have none.
vi.mock('./managed-agent-hook-controls', () => ({
  applyAgentStatusHooksEnabled: vi.fn(async () => []),
  installManagedAgentHooks: vi.fn(async () => []),
  removeManagedAgentHooks: vi.fn(async () => []),
  refreshManagedAgentHookScripts: vi.fn(async () => {}),
  getManagedAgentHookStatuses: vi.fn(async (agents: readonly string[]) =>
    agents.includes('codex')
      ? [
          {
            agent: 'codex',
            state: 'not_installed',
            configPath: '/qa/.codex/hooks.json',
            managedHooksPresent: false,
            detail: null
          }
        ]
      : []
  )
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

  it('applies opposite row edits in order even when reading leftover hooks takes time', async ({
    onTestFinished
  }) => {
    const first = profile(admitted(['pi']))
    const started = Promise.withResolvers<void>()
    const read = Promise.withResolvers<AgentHookInstallStatus[]>()
    vi.mocked(getManagedAgentHookStatuses).mockImplementationOnce(() => {
      started.resolve()
      return read.promise
    })
    onTestFinished(() => {
      vi.mocked(removeManagedAgentHooks).mockReset()
    })
    let present = true
    vi.mocked(removeManagedAgentHooks).mockImplementationOnce(async () => {
      present = false
      return []
    })
    const off = setAgentHookRow(first.store, { agent: 'codex', enabled: false })
    await started.promise
    await setAgentHookRow(first.store, { agent: 'codex', enabled: true })
    read.resolve([
      {
        agent: 'codex',
        state: 'installed',
        configPath: '/qa/.codex/hooks.json',
        managedHooksPresent: true,
        detail: null
      }
    ])
    await off
    expect(first.saved().agentHookAdmission).toMatchObject({ selectedHookIds: ['pi', 'codex'] })
    expect(present).toBe(true)

    const second = profile(admitted(['pi']))
    await Promise.all([
      setAgentHookRow(second.store, { agent: 'codex', enabled: true }),
      setAgentHookRow(second.store, { agent: 'codex', enabled: false })
    ])
    expect(second.saved().agentHookAdmission).toMatchObject({ selectedHookIds: ['pi'] })
    expect(present).toBe(false)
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
  const readAgentHookInstallFailures = (store: { getSettings: () => GlobalSettings }) =>
    readAgentHookFailures(store.getSettings()).map(({ status }) => status)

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

  it('shows hooks a turned-off agent left on disk as a failed removal after a restart, and turning it off removes them', async () => {
    const { store } = profile(admitted(['pi']))
    const present = outcome({ state: 'installed', managedHooksPresent: true, detail: null })
    vi.mocked(getManagedAgentHookStatuses)
      .mockResolvedValueOnce(present)
      .mockResolvedValueOnce(present)
    expect(await readAgentHookRows(store, ['codex'])).toEqual([
      { agent: 'codex', present: true, failure: { status: present[0], removing: true } }
    ])
    const heard: string[][] = []
    const stop = onAgentHookOutcomes((agents) => heard.push(agents))
    vi.mocked(removeManagedAgentHooks).mockResolvedValueOnce(outcome({ state: 'not_installed' }))
    await setAgentHookRow(store, { agent: 'codex', enabled: false })
    stop()
    expect(heard).toEqual([['codex']])
  })

  it('publishes only agents a hook write touched, never a skip', () => {
    const heard: string[][] = []
    const stop = onAgentHookOutcomes((agents) => heard.push(agents))
    const skipped = outcome({ state: 'skipped', skipReason: 'cli_not_found', detail: null })
    recordAgentHookOutcomes(
      [...skipped, ...outcome({ agent: 'cursor', state: 'installed', detail: null })],
      false
    )
    recordAgentHookOutcomes(skipped, false)
    stop()
    expect(heard).toEqual([['cursor']])
  })

  it('shows an enable that installs nothing as off with its reason, and a removal that finds nothing as done', async () => {
    const { store } = profile(admitted(['codex']))
    const refused = { ...failed, state: 'not_installed' as const, detail: 'Codex is too old' }
    vi.mocked(installManagedAgentHooks).mockResolvedValueOnce([refused])
    await setAgentHookRow(store, { agent: 'codex', enabled: true })
    expect(await readAgentHookRows(store, ['codex', 'pi'])).toEqual([
      { agent: 'codex', present: false, failure: { status: refused, removing: false } },
      { agent: 'pi', present: null, failure: undefined }
    ])
    vi.mocked(removeManagedAgentHooks).mockResolvedValueOnce(outcome({ state: 'not_installed' }))
    await setAgentHookRow(store, { agent: 'codex', enabled: false })
    expect(readAgentHookInstallFailures(store)).toEqual([])
  })

  it('keeps a startup install failure for the Settings list', async () => {
    const { store } = profile(admitted(['cursor']))
    const cursor = { ...failed, agent: 'cursor' as const, configPath: '/qa/.cursor/hooks.json' }
    vi.mocked(installManagedAgentHooks).mockResolvedValueOnce([cursor])
    await reconcileStartupManagedAgentHooks({
      getSettings: store.getSettings,
      isQuitting: () => false,
      shouldHydrateShellPath: false
    })
    expect(readAgentHookInstallFailures(store)).toEqual([cursor])
  })

  it('tells desktop subscribers when a runtime edit repairs hooks', async () => {
    const { store } = profile(admitted(['cursor']))
    const heard: string[][] = []
    const stop = onAgentHookOutcomes((agents) => heard.push(agents))
    vi.mocked(applyAgentStatusHooksEnabled).mockResolvedValueOnce(
      outcome({ agent: 'cursor', state: 'installed', detail: null })
    )
    await (
      await saveAgentHookEdit(store, { agentStatusHooksEnabled: true })
    ).hookResult
    stop()
    expect(heard).toEqual([['cursor']])
    expect(readAgentHookInstallFailures(store)).toEqual([])
  })
})
