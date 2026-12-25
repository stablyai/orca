import type * as NodeOs from 'node:os'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AGENT_HOOK_WRITE_TARGETS } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { getClaudeAgentViewService } from '../../claude/agent-view/agent-view-service'
import { openCodeHookService, openCode2HookService } from '../../opencode/status-hooks/hook-service'
import { cursorHookService } from '../../cursor/hook-service'
import { geminiHookService } from '../../gemini/hook-service'
import {
  failedAgentHooks,
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { grokHookService } from '../../grok/hook-service'
import { hermesHookService } from '../../hermes/hook-service'
import { advanceAgentHookAdmission, startAgentHookBirthProof } from './agent-hook-birth-proof'
import { reconcileStartupManagedAgentHooks } from './managed-agent-hook-startup'
import { kimiHookService } from '../../kimi/hook-service'
import { profileStateDatabaseFile } from '../../../shared/orca-profiles/profile-state-storage-paths'
import {
  closeTestStores,
  createStore,
  dataFile,
  readPersistedState,
  testState
} from '../../persistence/persistence-test-harness'
import {
  readAgentHookSettingsFromProfileState,
  updateAgentHookSettingsInProfileState
} from '../../persistence/profile-state/offline-access/profile-state-offline-settings'
import { RuntimeClientSettingsController } from '../../runtime/client/settings/runtime-client-settings'
import { agentHookTransportEnabled } from './agent-hook-host-settings'
import { disableHooksForUninstall } from './agent-hook-uninstall'
import { readAgentHookRows, setAgentHookRow } from './agent-hook-enable-result'
import { agentHookTransition, saveAgentHookEdit } from './agent-hook-settings-transition'
import * as controls from './managed-agent-hook-controls'
import * as cliPresence from './local-agent-cli-presence'
import {
  managedAgentHookEvents,
  mergeManagedAgentHookReport
} from './managed-agent-hook-status-report'
import { serializeManagedAgentHookWork } from './managed-agent-hook-controls'

const home = vi.hoisted(() => ({ path: '' }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeOs>()),
  homedir: () => home.path
}))

beforeEach(() => {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'orca-hook-edits-'))
  testState.dir = dir.path
  home.path = testState.dir
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(home.path, '.claude'))
  vi.stubEnv('KIRO_HOME', join(home.path, '.kiro'))
  vi.stubEnv('KIMI_CODE_HOME', join(home.path, '.kimi-code'))
  vi.stubEnv('ORCA_USER_DATA_PATH', join(home.path, 'orca'))
  return async () => {
    await closeTestStores()
    dir.remove()
  }
})

afterEach(() => {
  vi.unstubAllEnvs()
})

const chatExcept = (...keep: string[]) =>
  Object.fromEntries(
    AGENT_HOOK_WRITE_TARGETS.filter((id) => !keep.includes(id)).map((id) => [id, true])
  )

const runStartup = (store: ReturnType<typeof createStore>) =>
  reconcileStartupManagedAgentHooks({
    getSettings: () => store.getSettings(),
    isQuitting: () => false,
    shouldHydrateShellPath: false
  })

function chatStore() {
  const store = createStore()
  store.updateSettings({
    agentDefaultSurface: 'chat',
    agentStatusHooksEnabled: false,
    agentHookAdmission: { version: 3, phase: 'settled', autoOff: true }
  })
  return store
}

it('reports each affected agent when the edit fails outside an installer', async () => {
  const store = chatStore()
  const failure = new Error('edit interrupted')
  const install = vi.spyOn(controls, 'installManagedAgentHooks').mockRejectedValueOnce(failure)
  const remove = vi.spyOn(controls, 'removeManagedAgentHooks').mockRejectedValueOnce(failure)
  try {
    const enabled = await saveAgentHookEdit(store, {
      nativeChatProviders: { claude: false, codex: false }
    })
    const disabled = await saveAgentHookEdit(store, {}, { agents: ['claude'], enabled: false })
    const failed = { state: 'error', detail: 'edit interrupted' }
    expect(await enabled.hookResult).toMatchObject([
      { ...failed, agent: 'claude' },
      { ...failed, agent: 'codex' }
    ])
    expect(await disabled.hookResult).toMatchObject([{ ...failed, agent: 'claude' }])
  } finally {
    install.mockRestore()
    remove.mockRestore()
  }
})

it('merges overlapping row commands and keeps the master on with an empty selection after last-row off', async () => {
  const store = chatStore()
  store.updateSettings({ disabledTuiAgents: ['hermes'] })
  await Promise.all([
    saveAgentHookEdit(store, {}, { agents: ['pi'], enabled: true }),
    saveAgentHookEdit(store, {}, { agents: ['opencode'], enabled: true })
  ])
  expect(readPersistedState().settings.agentHookAdmission).toEqual({
    version: 3,
    phase: 'settled',
    selectedHookIds: ['hermes', 'pi', 'opencode']
  })
  await saveAgentHookEdit(store, {}, { agents: ['pi'], enabled: false })
  expect(store.getSettings().agentStatusHooksEnabled).toBe(true)
  await saveAgentHookEdit(store, {}, { agents: ['opencode'], enabled: false })
  await saveAgentHookEdit(store, {}, { agents: ['hermes'], enabled: false })
  expect(readPersistedState().settings.agentHookAdmission).toEqual({
    version: 3,
    phase: 'settled',
    selectedHookIds: []
  })
  expect(store.getSettings().agentStatusHooksEnabled).toBe(true)
})

it('enables hooks on a switch to CLI only after automatic off, preserving explicit off across surface edits', () => {
  const store = chatStore()
  const automatic = store.getSettings()
  const claudeCli = { nativeChatProviders: { claude: false } }
  const change = agentHookTransition(automatic, claudeCli)
  expect(change.patch.agentStatusHooksEnabled).toBe(true)
  expect(change.targets).toEqual(['claude'])

  store.updateSettings(agentHookTransition(automatic, { agentStatusHooksEnabled: false }).patch)
  const edits: Partial<typeof automatic>[] = [
    { agentDefaultSurface: 'terminal' },
    { agentDefaultSurface: 'chat' },
    claudeCli
  ]
  for (const edit of edits) {
    expect(agentHookTransition(store.getSettings(), edit)).toEqual({ patch: {}, targets: [] })
    store.updateSettings(edit)
  }
  expect(store.getSettings().agentStatusHooksEnabled).toBe(false)
})

it.each(['override', 'global'])(
  'starts local transport when only Hermes switches to CLI (%s)',
  (mode) => {
    const store = chatStore()
    if (mode === 'global') {
      store.updateSettings({ nativeChatProviders: chatExcept('hermes') })
    }
    const before = store.getSettings()
    const change = agentHookTransition(
      before,
      mode === 'global'
        ? { agentDefaultSurface: 'terminal' }
        : { nativeChatProviders: { hermes: false } }
    )
    expect(change.targets).toEqual(['hermes'])
    expect(change.patch.agentHookAdmission).toEqual({
      version: 3,
      phase: 'settled',
      selectedHookIds: ['hermes']
    })
    expect(agentHookTransportEnabled({ ...before, ...change.patch }, 'linux')).toBe(true)
  }
)

it('compares inherited preferences only for Chat-capable agents', async () => {
  const store = chatStore()
  const global = agentHookTransition(store.getSettings(), { agentDefaultSurface: 'terminal' })
  expect(global.targets).toContain('codex')
  expect(global.targets).not.toContain('amp')
  expect(global.targets).not.toContain('prime-agent')
  store.updateSettings({
    agentDefaultSurface: 'terminal',
    nativeChatProviders: { pi: true },
    disabledTuiAgents: ['hermes']
  })
  const saved = await saveAgentHookEdit(store, { nativeChatProviders: {} })
  expect(await saved.hookResult).toEqual([])
  expect(readPersistedState().settings.agentHookAdmission).toEqual({
    version: 3,
    phase: 'settled',
    selectedHookIds: ['hermes', 'pi']
  })
  expect(agentHookTransition(saved.result, { nativeChatProviders: { pi: true } }).patch).toEqual({})
})

function kimiStore(store = chatStore()) {
  const command = join(home.path, process.platform === 'win32' ? 'kimi.cmd' : 'kimi')
  writeFileSync(command, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', {
    mode: 0o755
  })
  store.updateSettings({ agentCmdOverrides: { kimi: command, cursor: command } })
  return store
}

it.each(['row', 'master', 'late install'])(
  'installs only the Hermes plugin after Chat setup (%s)',
  async (command) => {
    vi.stubEnv('HERMES_HOME', join(home.path, '.hermes'))
    const store = kimiStore(createStore())
    const commands = store.getSettings().agentCmdOverrides
    const hermes = join(home.path, process.platform === 'win32' ? 'hermes.cmd' : 'hermes')
    store.updateSettings({
      agentDefaultSurface: 'chat',
      agentCmdOverrides: {
        ...commands,
        hermes: command === 'late install' ? hermes : commands.kimi
      }
    })
    await startAgentHookBirthProof(store, {
      active: true,
      rootTrace: 'absent',
      readFootprint: async () => 'absent'
    })
    if (command === 'master') {
      expect((await hermesHookService.install()).state).toBe('installed')
    }
    store.updateOnboarding({ closedAt: 1 })
    await advanceAgentHookAdmission(store)
    if (command === 'master') {
      expect(hermesHookService.getStatus().state).toBe('installed')
    }
    const settings = store.getSettings()
    expect(settings.agentStatusHooksEnabled).toBe(false)
    expect(settings.agentHookAdmission).toEqual({ version: 3, phase: 'settled', autoOff: true })
    const startup = () => runStartup(store)
    if (command === 'late install') {
      await startup()
      const missing = hermesHookService.getStatus()
      expect(missing.state).toBe('not_installed')
      expect(mergeManagedAgentHookReport([missing], settings)[0].skipReason).toBe('cli_not_found')
      expect(
        mergeManagedAgentHookReport([missing], { ...settings, disabledTuiAgents: ['hermes'] })[0]
          .skipReason
      ).toBe('agent_disabled')
      writeFileSync(hermes, '', { mode: 0o755 })
    }
    await startup()
    expect(hermesHookService.getStatus().state).toBe('installed')
    expect(kimiHookService.getStatus().state).toBe('not_installed')
    expect(
      AGENT_HOOK_WRITE_TARGETS.filter((agent) => isAgentStatusHooksEnabledForAgent(settings, agent))
    ).toEqual(['hermes'])
    if (command === 'master') {
      await advanceAgentHookAdmission(store)
      expect(hermesHookService.getStatus().state).toBe('installed')
      const saved = await saveAgentHookEdit(store, { disabledTuiAgents: ['amp'] })
      await saved.hookResult
      expect(hermesHookService.getStatus().state).toBe('installed')
    }
    if (command === 'late install') {
      const switched = await saveAgentHookEdit(store, { nativeChatProviders: { kimi: false } })
      await switched.hookResult
      expect(isAgentStatusHooksEnabledForAgent(switched.result, 'hermes')).toBe(true)
    }
    const off =
      command === 'row'
        ? await saveAgentHookEdit(store, {}, { agents: ['hermes'], enabled: false })
        : await saveAgentHookEdit(store, { agentStatusHooksEnabled: false })
    await off.hookResult
    expect(off.result.agentStatusHooksEnabled).toBe(false)
    expect(hermesHookService.getStatus().state).toBe('not_installed')
    expect(isAgentStatusHooksEnabledForAgent(off.result, 'hermes')).toBe(false)
  }
)

it('repairs the Hermes launch home during automatic off and respects a disabled agent', async () => {
  vi.stubEnv('HERMES_HOME', join(home.path, '.hermes'))
  const store = kimiStore()
  const commands = store.getSettings().agentCmdOverrides
  store.updateSettings({ agentCmdOverrides: { ...commands, hermes: commands.kimi } })
  const runtime = new RuntimeClientSettingsController(store)
  const plugin = join(home.path, 'plugins', 'orca-status', '__init__.py')
  await runtime.update({ agentDefaultEnv: { hermes: { HERMES_HOME: home.path } } })
  expect(existsSync(plugin)).toBe(true)
  await runtime.update({ disabledTuiAgents: ['hermes'] })
  expect(isAgentStatusHooksEnabledForAgent(store.getSettings(), 'hermes')).toBe(false)
  expect(existsSync(plugin)).toBe(false)
})

it('installs hooks for both agents inheriting a global switch to CLI and skips Chat overrides', async () => {
  const store = kimiStore()
  const commands = store.getSettings().agentCmdOverrides
  store.updateSettings({
    agentCmdOverrides: { ...commands, gemini: commands.kimi },
    nativeChatProviders: chatExcept('kimi', 'cursor')
  })
  await new RuntimeClientSettingsController(store).update({ agentDefaultSurface: 'terminal' })
  await serializeManagedAgentHookWork(store.getSettings(), async () => {})
  expect(kimiHookService.getStatus().state).toBe('installed')
  expect(cursorHookService.getStatus().state).toBe('installed')
  expect(geminiHookService.getStatus().state).toBe('not_installed')
})

function installedKimiStore() {
  const store = kimiStore()
  store.updateSettings({
    agentStatusHooksEnabled: true,
    agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['kimi'] }
  })
  expect(kimiHookService.install().state).toBe('installed')
  return store
}

it('turns on a listed agent whose command is not on PATH, without widening automatic installs', async () => {
  vi.stubEnv('PATH', '')
  const store = chatStore()
  const automatic = await saveAgentHookEdit(store, { nativeChatProviders: { kimi: false } })
  expect(await automatic.hookResult).toMatchObject([{ skipReason: 'cli_not_found' }])
  expect(await setAgentHookRow(store, { agents: ['kimi'], enabled: true })).toEqual([])
  expect(kimiHookService.getStatus().state).toBe('installed')
})

it('retries a detected plugin without PATH and keeps the other agent installed', async () => {
  const store = chatStore()
  vi.stubEnv('XDG_CONFIG_HOME', home.path)
  vi.stubEnv('PATH', '')
  const dir = join(home.path, 'opencode', 'plugins')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'orca-opencode-status.js')
  writeFileSync(file, 'mine')
  const config = join(home.path, 'opencode')
  openCodeHookService.buildPtyEnv('waiting', undefined, config, 'waiting')
  openCode2HookService.buildPtyEnv('waiting2', undefined, config, 'waiting')
  const edit = { agents: ['opencode', 'opencode2'], enabled: true }
  const failed = [
    {
      agent: 'opencode',
      state: 'error',
      failureKind: 'write',
      configPath: file,
      errorCode: 'EEXIST'
    }
  ]
  expect(await setAgentHookRow(store, edit)).toMatchObject(failed)
  expect(await readAgentHookRows(store, edit.agents)).toEqual([
    { agent: 'opencode', present: false },
    { agent: 'opencode2', present: true }
  ])
  expect(existsSync(join(dir, 'orca-opencode2-status.js'))).toBe(true)
  const retry = { agents: ['opencode'], enabled: true, retry: 'saved' }
  expect(await setAgentHookRow(store, retry)).toMatchObject(failed)
  renameSync(file, join(dir, 'mine.js'))
  expect(await setAgentHookRow(store, retry)).toEqual([])
  expect(readFileSync(file, 'utf8')).toContain('OrcaOpenCodeStatusPlugin')
  await setAgentHookRow(store, { agents: ['opencode'], enabled: false })
  expect(await readAgentHookRows(store, ['opencode'])).toEqual([
    { agent: 'opencode', present: null }
  ])
  expect(existsSync(file)).toBe(true)
})

it('removes hooks on a row off even when the saved choice is already off', async () => {
  const store = installedKimiStore()
  store.updateSettings({
    agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['pi'] }
  })
  expect(await setAgentHookRow(store, { agents: ['kimi'], enabled: false })).toEqual([])
  expect(kimiHookService.getStatus().state).toBe('not_installed')
})

it('leaves the last of quick row clicks on disk in either direction', async () => {
  const store = installedKimiStore()
  store.updateSettings({
    agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['pi'] }
  })
  const click = (enabled: boolean) => setAgentHookRow(store, { agents: ['kimi'], enabled })
  await Promise.all([click(false), click(true)])
  expect(kimiHookService.getStatus().state).toBe('installed')
  await Promise.all([click(true), click(false)])
  expect(kimiHookService.getStatus().state).toBe('not_installed')
  expect(isAgentStatusHooksEnabledForAgent(store.getSettings(), 'kimi')).toBe(false)
})

it('counts an edit as failed on an error or when the disk does not match a choice still saved', () => {
  const status = (state: AgentHookInstallStatus['state'], managedHooksPresent = false) =>
    ({ agent: 'kimi', state, configPath: '', managedHooksPresent, detail: null }) as const
  const saved = (enabled: boolean): NonNullable<AgentStatusHooksSettings> => ({
    agentStatusHooksEnabled: true,
    agentHookAdmission: {
      version: 3,
      phase: 'settled',
      selectedHookIds: enabled ? ['kimi'] : []
    }
  })
  const failed = (enabled: boolean, result: AgentHookInstallStatus, stillSaved = true) =>
    failedAgentHooks(saved(stillSaved ? enabled : !enabled), [result], { enabled }).length === 1

  expect(failed(true, status('error', true))).toBe(true)
  expect(failed(true, status('not_installed'))).toBe(true)
  expect(failed(true, status('skipped'))).toBe(true)
  expect(failed(true, status('installed', true))).toBe(false)
  expect(failed(true, status('partial', true))).toBe(false)
  expect(failed(true, status('error'), false)).toBe(false)
  expect(failed(false, status('error'))).toBe(true)
  expect(failed(false, status('partial', true))).toBe(true)
  expect(failed(false, status('not_installed'))).toBe(false)
  expect(failed(false, status('error', true), false)).toBe(false)
})

it('never lets a stale row retry reverse a newer choice', async () => {
  const store = installedKimiStore()
  const retry = (enabled: boolean) =>
    setAgentHookRow(store, { agents: ['kimi'], enabled, retry: 'saved' })
  await Promise.all([setAgentHookRow(store, { agents: ['kimi'], enabled: false }), retry(true)])
  expect(isAgentStatusHooksEnabledForAgent(store.getSettings(), 'kimi')).toBe(false)
  expect(kimiHookService.getStatus().state).toBe('not_installed')
  await Promise.all([setAgentHookRow(store, { agents: ['kimi'], enabled: true }), retry(false)])
  expect(isAgentStatusHooksEnabledForAgent(store.getSettings(), 'kimi')).toBe(true)
  expect(kimiHookService.getStatus().state).toBe('installed')
})

it('retries several agents in one batch without a write, dropping one switched off meanwhile', async () => {
  const store = kimiStore()
  const commands = store.getSettings().agentCmdOverrides
  store.updateSettings({
    agentStatusHooksEnabled: true,
    agentCmdOverrides: { ...commands, gemini: commands.kimi },
    agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['kimi', 'cursor'] }
  })
  const flush = vi.spyOn(store, 'updateSettingsAndFlush')
  const install = vi.spyOn(controls, 'installManagedAgentHooks')
  let events = 0
  const count = () => (events += 1)
  managedAgentHookEvents.on('changed', count)
  try {
    const agents = ['kimi', 'gemini', 'cursor']
    const edit = { agents, enabled: true, origin: 'master', retry: 'saved' }
    expect(await setAgentHookRow(store, edit)).toEqual([])
    await serializeManagedAgentHookWork(null, async () => {})
    await vi.waitFor(() => expect(events).toBe(1))
    expect(install.mock.calls.map(([, options]) => options?.agents)).toEqual([['cursor', 'kimi']])
    expect(flush).toHaveBeenCalledTimes(1)
    expect(flush.mock.calls[0][1]?.shouldUpdate?.(store.getSettings())).toBe(false)
  } finally {
    managedAgentHookEvents.off('changed', count)
    install.mockRestore()
  }
  expect(kimiHookService.getStatus().state).toBe('installed')
  expect(cursorHookService.getStatus().state).toBe('installed')
  expect(geminiHookService.getStatus().state).toBe('not_installed')
})

it('does nothing on a Chat to CLI retry once the agent is back on Chat, and still needs its command', async () => {
  const store = installedKimiStore()
  store.updateSettings({ nativeChatProviders: { kimi: true } })
  const install = vi.spyOn(controls, 'installManagedAgentHooks')
  const retry = { agents: ['kimi'], enabled: true, origin: 'surface', retry: 'saved' }
  try {
    expect(await setAgentHookRow(store, retry)).toEqual([])
    expect(install).not.toHaveBeenCalled()
    vi.stubEnv('PATH', '')
    store.updateSettings({ nativeChatProviders: { kimi: false }, agentCmdOverrides: {} })
    writeFileSync(join(home.path, '.kimi-code', 'config.toml'), '')
    expect(await setAgentHookRow(store, retry)).toMatchObject([{ skipReason: 'cli_not_found' }])
    expect(kimiHookService.getStatus().state).toBe('not_installed')
  } finally {
    install.mockRestore()
  }
})

it('Try again never turns hooks back on after the user turned them off', async () => {
  const store = installedKimiStore()
  const on = { agents: ['kimi'], enabled: true, origin: 'row' }
  // This On is still saving when the main switch goes off, and only then fails.
  const save = Promise.withResolvers<never>()
  const flush = vi.spyOn(store, 'updateSettingsAndFlush').mockReturnValueOnce(save.promise)
  const lateSave = setAgentHookRow(store, on)
  await vi.waitFor(() => expect(flush).toHaveBeenCalledTimes(1))
  const off = await saveAgentHookEdit(store, { agentStatusHooksEnabled: false })
  await off.hookResult
  save.reject(new Error('disk I/O error'))
  await expect(lateSave).rejects.toThrow('disk I/O error')

  const install = vi.spyOn(controls, 'installManagedAgentHooks')
  try {
    // A failed install's toast from before the off, then the failed save's.
    for (const retry of ['saved', 'unsaved']) {
      expect(await setAgentHookRow(store, { ...on, retry })).toEqual([])
      expect(store.getSettings().agentStatusHooksEnabled).toBe(false)
      expect(readPersistedState().settings.agentStatusHooksEnabled).toBe(false)
    }
    expect(install).not.toHaveBeenCalled()
  } finally {
    install.mockRestore()
  }
  expect(kimiHookService.getStatus().state).toBe('not_installed')
})

it('does not report an install that the main switch stopped as a failure', async () => {
  const store = installedKimiStore()
  writeFileSync(join(home.path, '.kimi-code', 'config.toml'), '')
  const detect = vi
    .spyOn(cliPresence, 'detectLocalManagedAgentCliPresence')
    .mockImplementationOnce(async () => {
      await saveAgentHookEdit(store, { agentStatusHooksEnabled: false })
      return {}
    })
  try {
    expect(await setAgentHookRow(store, { agents: ['kimi'], enabled: true })).toEqual([])
    expect(detect).toHaveBeenCalledTimes(1)
  } finally {
    detect.mockRestore()
  }
})

it.each<{ selectedHookIds?: ['kimi'] }>([{ selectedHookIds: ['kimi'] }, {}])(
  'reinstalls missing hooks on a switch to CLI for an already selected agent (%o)',
  async (selection) => {
    const store = installedKimiStore()
    const agentHookAdmission = { version: 3, phase: 'settled', ...selection } as const
    store.updateSettings({ agentHookAdmission })
    writeFileSync(join(home.path, '.kimi-code', 'config.toml'), 'model = "keep"\n')
    expect(kimiHookService.getStatus().state).toBe('not_installed')
    const saved = await saveAgentHookEdit(store, { nativeChatProviders: { kimi: false } })
    await saved.hookResult
    expect(kimiHookService.getStatus().state).toBe('installed')
    expect(store.getSettings().agentHookAdmission).toEqual(agentHookAdmission)
  }
)

it('keeps a Grok opt-out file through a switch to CLI until Grok is turned on', async () => {
  vi.stubEnv('GROK_HOME', join(home.path, '.grok'))
  const store = installedKimiStore()
  const commands = store.getSettings().agentCmdOverrides
  store.updateSettings({ agentCmdOverrides: { ...commands, grok: commands.kimi } })
  const file = join(home.path, '.grok', 'hooks', 'orca-status.json')
  const retry = { agents: ['grok'], enabled: true, retry: 'saved', origin: 'surface' }
  mkdirSync(join(home.path, '.grok', 'hooks'), { recursive: true })
  writeFileSync(file, '{}')
  const saved = await saveAgentHookEdit(store, { nativeChatProviders: { grok: false } })
  expect(await saved.hookResult).toMatchObject([{ agent: 'grok', state: 'not_installed' }])
  expect(await setAgentHookRow(store, retry)).toEqual([])
  expect(readFileSync(file, 'utf8')).toBe('{}')
  await setAgentHookRow(store, { agents: ['grok'], enabled: true })
  expect(grokHookService.getStatus().state).toBe('installed')
})

it('reports Kimi as uninstalled immediately after an online master off reply', async () => {
  const store = installedKimiStore()
  await new RuntimeClientSettingsController(store).update({ agentStatusHooksEnabled: false })
  expect(kimiHookService.getStatus().state).toBe('not_installed')
})

it.skipIf(process.platform !== 'linux')(
  'keeps shared Kimi hooks on direct WSL row removal',
  async () => {
    const store = installedKimiStore()
    vi.stubEnv('ORCA_WSL_ORCAD_HOST', '1')
    vi.stubEnv('WSL_DISTRO_NAME', 'Ubuntu')
    const saved = await saveAgentHookEdit(store, {}, { agents: ['kimi'], enabled: false })
    await saved.hookResult
    expect(saved.result.agentHookAdmission).toMatchObject({ selectedHookIds: [] })
    expect(kimiHookService.getStatus().state).toBe('installed')
  }
)

it.each<'waiting' | 'settled'>(['waiting', 'settled'])(
  'keeps unrelated hooks when disabling an agent during %s automatic off',
  async (phase) => {
    const store = chatStore()
    store.updateSettings({ agentHookAdmission: { version: 3, phase, autoOff: true } })
    expect(kimiHookService.install().state).toBe('installed')
    const runtime = new RuntimeClientSettingsController(store)
    await runtime.update({ disabledTuiAgents: ['amp'] })
    await serializeManagedAgentHookWork(store.getSettings(), async () => {})
    expect(kimiHookService.getStatus().state).toBe('installed')
    await runtime.update({ disabledTuiAgents: ['kimi'] })
    await serializeManagedAgentHookWork(store.getSettings(), async () => {})
    expect(kimiHookService.getStatus().state).toBe('not_installed')
  }
)

it.skipIf(process.platform === 'win32')(
  'probes the newly selected CLI only once in a mixed runtime save',
  async () => {
    const store = chatStore()
    const command = join(home.path, 'claude')
    const probes = join(home.path, 'orca.versions')
    writeFileSync(
      command,
      '#!/bin/sh\necho "$1" >> "$ORCA_USER_DATA_PATH.versions"\necho "2.1.339 (Claude Code)"\n',
      { mode: 0o755 }
    )
    store.updateSettings({
      claudeSubagentNavigationEnabled: false,
      agentCmdOverrides: { claude: command },
      nativeChatProviders: chatExcept('claude')
    })
    await new RuntimeClientSettingsController(store).update({
      agentDefaultSurface: 'terminal',
      disabledTuiAgents: ['amp']
    })
    await serializeManagedAgentHookWork(store.getSettings(), async () => {})
    expect(readFileSync(probes, 'utf8')).toBe('--version\n')
  }
)

it('queues master removal before a later row enable while Agent View is busy', async () => {
  const store = kimiStore()
  expect(kimiHookService.install().state).toBe('installed')
  store.updateSettings({
    agentStatusHooksEnabled: true,
    agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['claude', 'kimi'] }
  })
  const gate = Promise.withResolvers<void>()
  const paused = Promise.withResolvers<void>()
  const view = vi.spyOn(getClaudeAgentViewService(), 'reconcile').mockImplementationOnce(() => {
    paused.resolve()
    return gate.promise
  })
  const off = new RuntimeClientSettingsController(store).update({ agentStatusHooksEnabled: false })
  try {
    await paused.promise
    const removed = serializeManagedAgentHookWork(
      store.getSettings(),
      async () => kimiHookService.getStatus().state
    )
    const saved = await saveAgentHookEdit(store, {}, { agents: ['kimi'], enabled: true })
    await saved.hookResult
    expect(await removed).toBe('not_installed')
  } finally {
    gate.resolve()
    view.mockRestore()
    await off
  }
  expect(kimiHookService.getStatus().state).toBe('installed')
})

it('returns the saved choice behind blocked startup and lets the CLI write finish after switching back to Chat', async () => {
  const store = kimiStore()
  const gate = Promise.withResolvers<void>()
  const startup = serializeManagedAgentHookWork(store.getSettings(), () => gate.promise)
  const config = join(home.path, '.kimi-code', 'config.toml')
  const saved = await saveAgentHookEdit(store, { nativeChatProviders: { kimi: false } })
  try {
    expect(readPersistedState().settings.agentStatusHooksEnabled).toBe(true)
    expect(existsSync(config)).toBe(false)
    await saveAgentHookEdit(store, { nativeChatProviders: {} })
  } finally {
    gate.resolve()
  }
  await startup
  expect(await saved.hookResult).toMatchObject([{ agent: 'kimi', state: 'installed' }])
  expect(readFileSync(config, 'utf8')).toContain('orca-managed-kimi-hooks')
  expect(existsSync(join(home.path, '.cursor', 'hooks.json'))).toBe(false)
  writeFileSync(config, 'model = "keep"\n')
  const retry = await saveAgentHookEdit(store, {}, { agents: ['kimi'], enabled: true })
  await retry.hookResult
  expect(readFileSync(config, 'utf8')).toContain('orca-managed-kimi-hooks')
  const removal = await saveAgentHookEdit(store, {}, { agents: ['kimi'], enabled: false })
  expect(await removal.hookResult).toMatchObject([{ agent: 'kimi', state: 'not_installed' }])
  store.updateSettings({ disabledTuiAgents: ['kimi'] })
  const skipped = await saveAgentHookEdit(store, {}, { agents: ['kimi'], enabled: true })
  expect(await skipped.hookResult).toMatchObject([
    { agent: 'kimi', state: 'skipped', skipReason: 'agent_disabled' }
  ])
  expect(
    existsSync(config) && readFileSync(config, 'utf8').includes('orca-managed-kimi-hooks')
  ).toBe(false)
})

it('preserves offline status membership and clears stale choices in the same master write', async () => {
  const store = chatStore()
  await saveAgentHookEdit(store, {}, { agents: ['pi'], enabled: true })
  await closeTestStores()
  const location = {
    dataFile: dataFile(),
    databaseFile: profileStateDatabaseFile(testState.dir),
    profileId: 'persistence-test'
  }
  expect(readAgentHookSettingsFromProfileState(location).agentHookAdmission).toEqual({
    version: 3,
    phase: 'settled',
    selectedHookIds: ['hermes', 'pi']
  })
  updateAgentHookSettingsInProfileState(location, true)
  expect(readPersistedState().settings.agentHookAdmission).toEqual({ version: 3, phase: 'settled' })
  expect(readPersistedState().settings.agentStatusHooksEnabled).toBe(true)
})

it('drains an in-flight writer before uninstall cleanup and retires automatic off', async () => {
  const store = chatStore()
  const gate = Promise.withResolvers<void>()
  const disabled = Promise.withResolvers<void>()
  const unsubscribe = store.onSettingsChanged((updates) => {
    if (updates.agentHookAdmission) {
      disabled.resolve()
    }
  })
  const order: string[] = []
  const startup = serializeManagedAgentHookWork(store.getSettings(), async () => {
    await gate.promise
    order.push('writer')
  })
  const uninstall = disableHooksForUninstall(store).then(() => order.push('cleanup'))
  try {
    await disabled.promise
    expect(readPersistedState().settings.agentHookAdmission).toEqual({
      version: 3,
      phase: 'settled'
    })
  } finally {
    unsubscribe()
    gate.resolve()
  }
  await Promise.all([startup, uninstall])
  expect(order).toEqual(['writer', 'cleanup'])
})

it('retires automatic intent on a repeated runtime off and leaves an explicit choice ahead of onboarding', async () => {
  const store = chatStore()
  store.updateSettings({ agentHookAdmission: { version: 3, phase: 'waiting', autoOff: true } })
  const runtime = new RuntimeClientSettingsController(store)
  await runtime.update({ agentStatusHooksEnabled: false })
  expect(readPersistedState().settings.agentHookAdmission).toEqual({ version: 3, phase: 'settled' })
  expect(store.getSettings().agentStatusHooksEnabled).toBe(false)
  store.updateSettings({ agentDefaultSurface: 'terminal', nativeChatProviders: { pi: true } })
  await runtime.update({ agentDefaultSurface: 'chat' })
  expect(store.getSettings().agentStatusHooksEnabled).toBe(false)
})

it.each(['chat', 'terminal'] as const)(
  'waits through Back and restart until setup closes on %s',
  async (last) => {
    vi.stubEnv('XDG_CONFIG_HOME', home.path)
    let store = kimiStore(createStore())
    const first = last === 'chat' ? 'terminal' : 'chat'
    const start = () =>
      startAgentHookBirthProof(store, { rootTrace: 'absent', readFootprint: async () => 'absent' })
    await start()
    const step = async (agentDefaultSurface: 'chat' | 'terminal') => {
      const saved = await saveAgentHookEdit(store, { agentDefaultSurface })
      await saved.hookResult
      store.updateOnboarding({ lastCompletedStep: 1 })
      await advanceAgentHookAdmission(store)
      await runStartup(store)
      expect(existsSync(join(home.path, '.kimi-code', 'config.toml'))).toBe(false)
      expect(store.getSettings().agentHookAdmission).toMatchObject({ version: 3, phase: 'waiting' })
    }
    await step(first)
    await closeTestStores()
    store = createStore()
    await start()
    expect(store.getSettings().agentDefaultSurface).toBe(first)
    await step(last)
    await step(first)
    await step(last)
    store.updateOnboarding({ closedAt: 1 })
    await advanceAgentHookAdmission(store)
    const settings = store.getSettings()
    expect(settings.agentHookAdmission).toEqual(
      last === 'chat'
        ? { version: 3, phase: 'settled', autoOff: true }
        : { version: 3, phase: 'awaiting_launch' }
    )
    expect(isAgentStatusHooksEnabledForAgent(settings, 'amp')).toBe(last === 'terminal')
  }
)

it('removes leftover hooks on repeated online master off', async () => {
  const store = chatStore()
  const runtime = new RuntimeClientSettingsController(store)
  for (let i = 0; i < 2; i++) {
    expect(kimiHookService.install().state).toBe('installed')
    await runtime.update({ agentStatusHooksEnabled: false })
    expect(kimiHookService.getStatus().state).toBe('not_installed')
  }
})

it('reads only the agents a switch-off failed on as still hooked, and nothing puts hooks back', async () => {
  const store = installedKimiStore()
  const names = ['gemini', 'cursor', 'kimi', 'kiro']
  expect(await setAgentHookRow(store, { agents: names, enabled: true })).toEqual([])
  const file = geminiHookService.getStatus().configPath
  const hooked = readFileSync(file, 'utf8')
  writeFileSync(file, `${hooked} oops`)
  const present = async () =>
    (await readAgentHookRows(store, names)).flatMap((row) => (row.present ? [row.agent] : []))

  // Read before the removal settles, as a window does when it hears about the saved choice.
  const off = await saveAgentHookEdit(store, { agentStatusHooksEnabled: false })
  expect(await present()).toEqual(['gemini'])
  expect(await off.hookResult).toContainEqual(expect.objectContaining({ agent: 'gemini' }))
  expect(readPersistedState().settings.agentStatusHooksEnabled).toBe(false)

  const retry = { agents: ['gemini'], enabled: false, origin: 'master', retry: 'saved' }
  expect(await setAgentHookRow(store, retry)).toMatchObject([{ agent: 'gemini' }])
  expect(await setAgentHookRow(store, { agents: ['cursor'], enabled: true })).toEqual([])
  expect(await present()).toEqual(['gemini', 'cursor'])

  // A repaired file shows what it holds, and a restart never writes to it.
  writeFileSync(file, hooked)
  await runStartup(store)
  expect(readFileSync(file, 'utf8')).toBe(hooked)
  expect(await setAgentHookRow(store, retry)).toEqual([])
  expect(await present()).toEqual(['cursor'])

  // Kiro's own hooks file is separate from its agents, and failing to clear it is a failure too.
  const kiroHooks = join(home.path, '.kiro', 'hooks', 'orca-agent-status.json')
  const kiroOff = () => setAgentHookRow(store, { agents: ['kiro'], enabled: false })
  const kiroErr = { agent: 'kiro', state: 'error', configPath: kiroHooks }
  writeFileSync(kiroHooks, '{ oops')
  writeFileSync(file, '{')
  const failed = await setAgentHookRow(store, { agents: ['gemini', 'kiro'], enabled: false })
  expect(failed).toMatchObject([{ agent: 'gemini' }, { ...kiroErr, failureKind: 'parse' }])
  expect(await present()).toEqual(['gemini', 'cursor', 'kiro'])

  // Repaired files (including a conflict file someone else wrote) read off, and a later error is not the old failure.
  writeFileSync(kiroHooks, '{}')
  writeFileSync(file, '{}')
  expect(await present()).toEqual(['cursor'])
  expect(await kiroOff()).toEqual([])
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    chmodSync(kiroHooks, 0o000)
    try {
      expect(await kiroOff()).toMatchObject([{ ...kiroErr, failureKind: 'read' }])
      expect(await present()).toEqual(['cursor', 'kiro'])
    } finally {
      chmodSync(kiroHooks, 0o600)
    }
    expect(await present()).toEqual(['cursor'])
  }
  writeFileSync(kiroHooks, '{')
  writeFileSync(file, '{')
  expect(await present()).toEqual(['cursor'])
})
