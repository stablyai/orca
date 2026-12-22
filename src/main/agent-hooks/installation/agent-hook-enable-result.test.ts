import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeCodexAccountHooks } from '../../codex/hooks/installation/codex-hook-local-maintenance'
import { readCodexHookHomeStatus } from '../../codex/hooks/reconciliation/codex-hook-status'
import { cursorHookService } from '../../cursor/hook-service'
import { droidHookService } from '../../droid/hook-service'
import { dshHookService } from '../../dsh/hook-service'
import { hermesHookService } from '../../hermes/hook-service'
import { writePluginFiles } from '../../hermes/hermes-home-filesystem'
import { museHookService } from '../../muse/hook-service'
import { grokHookService } from '../../grok/hook-service'
import { jcodeHookService } from '../../jcode/hook-service'
import { getKiroStandaloneHooksStatus } from '../../kiro/standalone-hooks'
import { KiroHookService } from '../../kiro/hook-service'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { AgentHookWriteTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  isAgentHookRowChecked,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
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

const home = vi.hoisted(() => ({ path: '' }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeOs>()),
  homedir: () => home.path
}))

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
    vi.mocked(getManagedAgentHookStatuses).mockResolvedValueOnce(
      outcome({ state: 'installed', managedHooksPresent: true, detail: null })
    )
    vi.mocked(removeManagedAgentHooks).mockResolvedValueOnce(
      outcome({ state: 'not_installed', detail: null })
    )
    await setAgentHookRow(store, { agent: 'codex', enabled: false })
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
      'enable'
    )
    recordAgentHookOutcomes(skipped, 'enable')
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

describe('hook repairs on disk', () => {
  beforeEach(() => {
    const dir = mkdtempDisposableSync(join(tmpdir(), 'orca-hook-repair-'))
    home.path = dir.path
    vi.stubEnv('KIRO_HOME', join(dir.path, '.kiro'))
    vi.mocked(getManagedAgentHookStatuses).mockImplementation(async () => [
      cursorHookService.getStatus()
    ])
    vi.mocked(removeManagedAgentHooks).mockImplementation(async () => [cursorHookService.remove()])
    return () => {
      vi.mocked(installManagedAgentHooks).mockReset()
      vi.mocked(getManagedAgentHookStatuses).mockReset()
      vi.mocked(removeManagedAgentHooks).mockReset()
      vi.unstubAllEnvs()
      dir.remove()
    }
  })

  it('keeps Droid checked after restart when damaged settings blocked removal from hooks.json', async () => {
    const factory = join(home.path, '.factory')
    vi.stubEnv('FACTORY_HOME_OVERRIDE', home.path)
    mkdirSync(factory)
    writeFileSync(join(factory, 'hooks.json'), '{"Stop":[]}')
    expect(droidHookService.install().state).toBe('installed')
    writeFileSync(join(factory, 'settings.json'), '{')
    expect(droidHookService.remove().state).toBe('error')

    vi.resetModules()
    const cold = await import('./agent-hook-enable-result')
    vi.mocked(getManagedAgentHookStatuses).mockImplementation(async () => [
      droidHookService.getStatus()
    ])
    const [row] = await cold.readAgentHookRows(profile(admitted(['pi'])).store, ['droid'])
    expect(row).toMatchObject({
      present: true,
      failure: { removing: true, status: { state: 'error', failureKind: 'parse' } }
    })
    expect(isAgentHookRowChecked(false, row)).toBe(true)
  })

  it('finds managed Muse commands despite malformed settings', () => {
    vi.stubEnv('XDG_CONFIG_HOME', join(home.path, '.config'))
    const { configPath } = museHookService.install()
    writeFileSync(configPath, '{')
    expect(museHookService.getStatus()).toMatchObject({
      state: 'error',
      managedHooksPresent: true,
      failureKind: 'parse'
    })
  })

  it('finds managed DSH commands despite an unreadable patch', async () => {
    vi.stubEnv('DSH_HOME', join(home.path, '.dsh'))
    const { configPath } = await dshHookService.install()
    renameSync(configPath, `${configPath}.saved`)
    mkdirSync(configPath)
    expect(await dshHookService.getStatus()).toMatchObject({
      state: 'error',
      managedHooksPresent: true
    })
  })

  it('finds the managed Hermes plugin despite an unreadable config', () => {
    const root = join(home.path, '.hermes')
    vi.stubEnv('HERMES_HOME', root)
    writePluginFiles()
    mkdirSync(join(root, 'config.yaml'))
    expect(hermesHookService.getStatus()).toMatchObject({
      state: 'error',
      managedHooksPresent: true
    })
  })

  it('keeps Jcode and Cursor off through retry and restart with their shared scripts intact', async ({
    onTestFinished
  }) => {
    vi.stubEnv('JCODE_HOME', join(home.path, '.jcode'))
    const { store } = profile(admitted(['jcode', 'cursor']))
    const agents = ['jcode', 'cursor']
    const services = [jcodeHookService, cursorHookService]
    vi.mocked(getManagedAgentHookStatuses).mockImplementation(async (ids) =>
      services.map((service) => service.getStatus()).filter(({ agent }) => ids?.includes(agent))
    )
    const published: unknown[] = []
    onTestFinished(
      onAgentHookOutcomes((_, row) => {
        if (row) {
          published.push(row)
        }
      })
    )
    const off = agents.map((agent) => ({ agent, present: false, failure: undefined }))
    for (const service of services) {
      const { agent, state } = service.install()
      expect(state).toBe('installed')
      vi.mocked(removeManagedAgentHooks).mockImplementation(async () => [service.remove()])
      await setAgentHookRow(store, { agent, enabled: false })
    }
    expect(store.getSettings().agentHookAdmission).toMatchObject({ selectedHookIds: [] })
    expect.soft(await readAgentHookRows(store, agents)).toEqual(off)
    for (const service of services) {
      const { agent } = service.getStatus()
      vi.mocked(removeManagedAgentHooks).mockImplementation(async () => [service.remove()])
      await setAgentHookRow(store, { agent, enabled: false, retry: true })
      const ext = process.platform === 'win32' ? 'cmd' : 'sh'
      expect(existsSync(join(home.path, '.orca', 'agent-hooks', `${agent}-hook.${ext}`))).toBe(true)
    }
    expect.soft(published).toEqual(off)
    expect.soft(await readAgentHookRows(store, agents)).toEqual(off)
    vi.resetModules()
    const cold = await import('./agent-hook-enable-result')
    expect(await cold.readAgentHookRows(profile(admitted([])).store, agents)).toEqual(off)
  })

  it('preserves a Grok startup opt-out through a switch to Terminal until explicitly enabled', async () => {
    const { store } = profile({
      agentStatusHooksEnabled: true,
      agentHookAdmission: { version: 3, phase: 'settled' },
      agentDefaultSurface: 'chat'
    })
    vi.stubEnv('GROK_HOME', join(home.path, '.grok'))
    const dir = join(home.path, '.grok', 'hooks')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'orca-status.json')
    writeFileSync(file, '{}')
    vi.mocked(installManagedAgentHooks).mockImplementation(async (_, options) => [
      grokHookService.install(options)
    ])
    await reconcileStartupManagedAgentHooks({
      getSettings: store.getSettings,
      isQuitting: () => false,
      shouldHydrateShellPath: false
    })
    const edit = await saveAgentHookEdit(store, { agentDefaultSurface: 'terminal' })
    expect(await edit.hookResult).toEqual([])
    expect(readFileSync(file, 'utf8')).toBe('{}')
    expect(existsSync(`${file}.bak`)).toBe(false)
    await setAgentHookRow(store, { agent: 'grok', enabled: true })
    expect(grokHookService.getStatus().state).toBe('installed')
  })

  it('clears failed installs and removals only once Cursor confirms the external repair', async () => {
    const { store } = profile(admitted(['cursor']))
    const { configPath } = cursorHookService.install()
    const good = readFileSync(configPath)
    writeFileSync(configPath, '{')
    recordAgentHookOutcomes([cursorHookService.install()], 'enable')
    const read = () => readAgentHookRows(store, ['cursor'])
    expect(await read()).toMatchObject([{ failure: { removing: false } }])
    writeFileSync(configPath, good)
    expect(await read()).toEqual([{ agent: 'cursor', present: true, failure: undefined }])
    expect(readAgentHookFailures(store.getSettings())).toEqual([])

    writeFileSync(configPath, '{')
    await setAgentHookRow(store, { agent: 'cursor', enabled: false })
    expect(await read()).toMatchObject([{ failure: { removing: true } }])
    writeFileSync(configPath, '{"hooks":{}}')
    expect(await read()).toEqual([{ agent: 'cursor', present: false, failure: undefined }])
    expect(readAgentHookFailures(store.getSettings())).toEqual([])
  })

  it('does not recreate a moved Cursor file or rotate its backup on removal retry', async () => {
    const { store } = profile(admitted(['cursor']))
    const { configPath } = cursorHookService.install()
    const backup = `${configPath}.bak`
    const good = readFileSync(configPath, 'utf8')
    writeFileSync(backup, good)
    const off = { agent: 'cursor', enabled: false }
    writeFileSync(configPath, '{')
    await setAgentHookRow(store, off)
    expect(readAgentHookFailures(store.getSettings())).toMatchObject([{ removing: true }])
    const retry = { ...off, retry: true }
    await setAgentHookRow(store, retry)
    expect(readAgentHookFailures(store.getSettings())).toMatchObject([{ removing: true }])
    renameSync(configPath, `${configPath}.moved`)
    await setAgentHookRow(store, retry)
    expect(existsSync(configPath)).toBe(false)
    expect(readAgentHookFailures(store.getSettings())).toEqual([])

    writeFileSync(configPath, '{')
    recordAgentHookOutcomes([cursorHookService.remove()], 'remove')
    const repaired = '{"version":1,"hooks":{}}'
    writeFileSync(configPath, repaired)
    await setAgentHookRow(store, retry)
    expect(readFileSync(configPath, 'utf8')).toBe(repaired)
    expect(readFileSync(backup, 'utf8')).toBe(good)
    expect(readAgentHookFailures(store.getSettings())).toEqual([])
  })

  it('keeps and retries an inactive Codex account failure when the launch home is empty', async () => {
    const { store } = profile(admitted([]))
    const active = join(home.path, 'active')
    const inactive = join(home.path, 'inactive')
    mkdirSync(inactive)
    const file = join(inactive, 'hooks.json')
    writeFileSync(file, '{')
    const status = () => readCodexHookHomeStatus(active, null)
    const remove = () => removeCodexAccountHooks([active, inactive], async () => status())
    vi.mocked(getManagedAgentHookStatuses).mockImplementation(async () => [status()])
    vi.mocked(removeManagedAgentHooks).mockImplementation(async () => [await remove()])
    recordAgentHookOutcomes([await remove()], 'remove')
    const read = () => readAgentHookRows(store, ['codex'])
    const retry = { agent: 'codex', enabled: false, retry: true }
    const failed = [{ failure: { removing: true, status: { state: 'error' } } }]
    expect(await read()).toMatchObject(failed)
    await setAgentHookRow(store, retry)
    expect(await read()).toMatchObject(failed)
    writeFileSync(file, '{}')
    await setAgentHookRow(store, retry)
    expect(await read()).toMatchObject([{ failure: undefined }])
  })

  function useKiro() {
    const kiro = new KiroHookService()
    vi.mocked(getManagedAgentHookStatuses).mockImplementation(async () => [kiro.getStatus()])
    vi.mocked(removeManagedAgentHooks).mockImplementation(async () => [kiro.remove()])
    return kiro
  }

  it('keeps installed Kiro globals on and removable after restart despite a malformed agent', async () => {
    const { store } = profile(admitted(['kiro']))
    const kiro = useKiro()
    const dir = join(home.path, '.kiro', 'agents')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'bad.json'), '{')
    kiro.install()
    expect(getKiroStandaloneHooksStatus().state).toBe('installed')

    vi.resetModules()
    const startup = await import('./managed-agent-hook-startup')
    const rows = await import('./agent-hook-enable-result')
    vi.mocked(installManagedAgentHooks).mockImplementation(async () => [kiro.install()])
    await startup.reconcileStartupManagedAgentHooks({
      getSettings: store.getSettings,
      isQuitting: () => false,
      shouldHydrateShellPath: false
    })
    const [row] = await rows.readAgentHookRows(store, ['kiro'])
    expect(row).toMatchObject({
      present: true,
      failure: { removing: false, status: { detail: 'bad.json is not valid JSON' } }
    })
    const selected = isAgentStatusHooksEnabledForAgent(store.getSettings(), 'kiro')
    expect(isAgentHookRowChecked(selected, row)).toBe(true)
    await rows.setAgentHookRow(store, { agent: 'kiro', enabled: false })
    expect(existsSync(getKiroStandaloneHooksStatus().configPath)).toBe(false)
  })

  it('removes known Kiro hooks despite a malformed custom agent', async () => {
    const { store } = profile(admitted([]))
    const kiro = useKiro()
    kiro.install()
    const dir = join(home.path, '.kiro', 'agents')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'bad.json')
    writeFileSync(file, '{')
    expect(kiro.getStatus()).toMatchObject({ state: 'error', managedHooksPresent: true })
    await setAgentHookRow(store, { agent: 'kiro', enabled: false, retry: true })
    expect(existsSync(join(home.path, '.kiro', 'hooks', 'orca-agent-status.json'))).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe('{')
    expect(kiro.getStatus()).toMatchObject({ state: 'error', managedHooksPresent: false })
  })

  it('keeps a failed Kiro removal across reopen and retry while the standalone file is malformed', async () => {
    const { store } = profile(admitted([]))
    const kiro = useKiro()
    const dir = join(home.path, '.kiro', 'hooks')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'orca-agent-status.json')
    writeFileSync(file, '{')
    const status = kiro.getStatus()
    expect(status).toMatchObject({
      state: 'not_installed',
      detail: expect.stringContaining('parse')
    })
    recordAgentHookOutcomes([{ ...status, state: 'error' }], 'remove')
    const read = () => readAgentHookRows(store, ['kiro'])
    expect(await read()).toMatchObject([{ failure: { removing: true } }])
    await setAgentHookRow(store, { agent: 'kiro', enabled: false, retry: true })
    expect(await read()).toMatchObject([{ failure: { removing: true } }])
    renameSync(file, `${file}.moved`)
    expect(await read()).toMatchObject([{ failure: undefined }])
  })

  it('reads Kiro status once across leftover removal and the open list refresh', async ({
    onTestFinished
  }) => {
    const { store } = profile(admitted(['pi']))
    const dir = join(home.path, '.kiro', 'agents')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'first.json'), '{}')
    class CountingKiro extends KiroHookService {
      reads = 0
      override getStatus() {
        this.reads++
        return super.getStatus()
      }
    }
    const kiro = new CountingKiro()
    kiro.install()
    vi.mocked(getManagedAgentHookStatuses).mockImplementation(async () => [kiro.getStatus()])
    vi.mocked(removeManagedAgentHooks).mockImplementation(async () => [kiro.remove()])
    const read = () => readAgentHookRows(store, ['kiro'])
    expect(await read()).toMatchObject([{ present: true }])
    let refresh: Promise<boolean | null> = Promise.resolve(true)
    onTestFinished(
      onAgentHookOutcomes((agents, row) => {
        if (agents.includes('kiro')) {
          refresh = row ? Promise.resolve(row.present) : read().then(([state]) => state.present)
        }
      })
    )
    kiro.reads = 0
    await setAgentHookRow(store, { agent: 'kiro', enabled: false, retry: true })
    expect(await refresh).toBe(false)
    expect(kiro.reads).toBe(1)
  })
})
