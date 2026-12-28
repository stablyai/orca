import type * as NodeOs from 'node:os'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { kimiHookService } from '../../kimi/hook-service'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState
} from '../../persistence/persistence-test-harness'
import { setAgentHookRow } from './agent-hook-enable-result'
import { captureAgentHookLaunch } from './agent-hook-launch-state'
import { saveAgentHookEdit } from './agent-hook-settings-transition'
import { serializeManagedAgentHookWork } from './managed-agent-hook-controls'
import { ProfileStateSqliteAuthority } from '../../persistence/profile-state/profile-state-sqlite-authority'
import { RuntimeClientSettingsController } from '../../runtime/client/settings/runtime-client-settings'
import { reconcileManagedAgentHooksForLaunch } from './managed-agent-hook-launch-reconcile'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import '../../claude/agent-view/agent-view-service'
import '../../opencode/status-hooks/hook-service'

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

function chatStore() {
  const store = createStore()
  store.updateSettings({
    agentDefaultSurface: 'chat',
    agentStatusHooksEnabled: false,
    agentHookAdmission: { version: 3, phase: 'settled', autoOff: true }
  })
  return store
}

function kimiStore(store = chatStore()) {
  const command = join(home.path, process.platform === 'win32' ? 'kimi.cmd' : 'kimi')
  writeFileSync(command, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', {
    mode: 0o755
  })
  store.updateSettings({ agentCmdOverrides: { kimi: command, cursor: command } })
  return store
}

function installedKimiStore() {
  const store = kimiStore()
  store.updateSettings({
    agentStatusHooksEnabled: true,
    agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['kimi'] }
  })
  expect(kimiHookService.install().state).toBe('installed')
  return store
}

it('keeps a racing launch off while an older profile fails to save a re-enable', async () => {
  const store = createStore()
  const client = new RuntimeClientSettingsController(store)
  const enabled = () => isAgentStatusHooksEnabledForAgent(store.getSettings(), 'codex')
  async function refuseSave(save: () => Promise<unknown>) {
    await store.flushPendingOrThrowAsync()
    let duringWrite: boolean | undefined
    const write = vi
      .spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains')
      .mockImplementationOnce(() => {
        duringWrite = enabled()
        throw new Error('settings write failed')
      })
    try {
      await expect(save()).rejects.toThrow('settings write failed')
    } finally {
      write.mockRestore()
    }
    expect(duringWrite).toBe(false)
    expect(enabled()).toBe(false)
  }
  store.updateSettings({ agentStatusHooksEnabled: false })
  await refuseSave(() => saveAgentHookEdit(store, { agentStatusHooksEnabled: true }))
  store.updateSettings({ agentStatusHooksEnabled: true, disabledTuiAgents: ['codex'] })
  await refuseSave(() =>
    client.mutateAgentLaunch({ type: 'availability', agent: 'codex', enabled: true })
  )
})

it('honors rapid opt-outs and defers a re-enable until that agent launches', async () => {
  const store = installedKimiStore()
  store.updateSettings({
    agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['pi'] }
  })
  const click = (enabled: boolean) => setAgentHookRow(store, { agents: ['kimi'], enabled })
  await Promise.all([click(false), click(true)])
  expect(kimiHookService.getStatus().state).toBe('not_installed')
  await reconcileManagedAgentHooksForLaunch(() => store.getSettings(), 'kimi')
  expect(kimiHookService.getStatus().state).toBe('installed')
  await Promise.all([click(true), click(false)])
  await reconcileManagedAgentHooksForLaunch(() => store.getSettings(), 'kimi')
  expect(isAgentStatusHooksEnabledForAgent(store.getSettings(), 'pi')).toBe(true)
  expect(kimiHookService.getStatus().state).toBe('not_installed')
  expect(isAgentStatusHooksEnabledForAgent(store.getSettings(), 'kimi')).toBe(false)
})

it('does not revive a pending plugin launch when its local row is turned off and back on', async () => {
  const store = createStore()
  store.updateSettings({
    agentStatusHooksEnabled: true,
    agentHookAdmission: { version: 3, phase: 'settled' }
  })
  const pending = captureAgentHookLaunch('omp')
  const guest = captureAgentHookLaunch('omp', true)
  const other = captureAgentHookLaunch('pi')
  await setAgentHookRow(store, { agents: ['omp'], enabled: false })
  await setAgentHookRow(store, { agents: ['omp'], enabled: true })
  expect(isAgentStatusHooksEnabledForAgent(store.getSettings(), 'omp')).toBe(true)
  expect(pending()).toBe(false)
  expect(guest()).toBe(true)
  expect(other()).toBe(true)
})

it('keeps a paired disable queued across re-enable while another agent is cleaning up', async () => {
  const store = installedKimiStore()
  store.updateSettings({ disabledTuiAgents: [] })
  const client = new RuntimeClientSettingsController(store)
  const change = (agent: 'cursor' | 'kimi', enabled: boolean) =>
    client.mutateAgentLaunch({ type: 'availability', agent, enabled })
  const release = Promise.withResolvers<void>()
  const busy = serializeManagedAgentHookWork(() => release.promise)
  try {
    await change('cursor', false)
    await change('kimi', false)
    await change('kimi', true)
  } finally {
    release.resolve()
    await busy
  }
  const state = await serializeManagedAgentHookWork(async () => kimiHookService.getStatus().state)
  expect(state).toBe('not_installed')
  await reconcileManagedAgentHooksForLaunch(() => store.getSettings(), 'kimi')
  expect(kimiHookService.getStatus().state).toBe('installed')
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

  for (const retry of ['saved', 'unsaved']) {
    expect(await setAgentHookRow(store, { ...on, retry })).toEqual([])
    expect(store.getSettings().agentStatusHooksEnabled).toBe(false)
    expect(readPersistedState().settings.agentStatusHooksEnabled).toBe(false)
  }
  expect(kimiHookService.getStatus().state).toBe('not_installed')
})
