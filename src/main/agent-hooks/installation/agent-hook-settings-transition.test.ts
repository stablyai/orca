import type * as NodeOs from 'node:os'
import { existsSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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
import { disableHooksForUninstall } from './agent-hook-uninstall'
import { agentHookTransition, saveAgentHookEdit } from './agent-hook-settings-transition'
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

it('merges overlapping row commands and keeps the master on with an empty selection after last-row off', async () => {
  const store = chatStore()
  await Promise.all([
    saveAgentHookEdit(store, {}, { agent: 'pi', enabled: true }),
    saveAgentHookEdit(store, {}, { agent: 'opencode', enabled: true })
  ])
  expect(readPersistedState().settings.agentHookAdmission).toEqual({
    version: 3,
    phase: 'settled',
    selectedHookIds: ['pi', 'opencode']
  })
  await saveAgentHookEdit(store, {}, { agent: 'pi', enabled: false })
  expect(store.getSettings().agentStatusHooksEnabled).toBe(true)
  await saveAgentHookEdit(store, {}, { agent: 'opencode', enabled: false })
  expect(readPersistedState().settings.agentHookAdmission).toEqual({
    version: 3,
    phase: 'settled',
    selectedHookIds: []
  })
  expect(store.getSettings().agentStatusHooksEnabled).toBe(true)
})

it('compares inherited preferences only for Chat-capable agents and keeps plugin enablement launch-only', async () => {
  const store = chatStore()
  const global = agentHookTransition(store.getSettings(), { agentDefaultSurface: 'terminal' })
  expect(global.targets).toContain('codex')
  expect(global.targets).not.toContain('amp')
  expect(global.targets).not.toContain('prime-agent')
  store.updateSettings({ agentDefaultSurface: 'terminal', nativeChatProviders: { pi: true } })
  const saved = await saveAgentHookEdit(store, { nativeChatProviders: {} })
  expect(saved.hookResult.targets).toEqual(['pi'])
  expect(saved.hookResult.statuses).toEqual([])
  expect(readPersistedState().settings.agentHookAdmission).toEqual({
    version: 3,
    phase: 'settled',
    selectedHookIds: ['pi']
  })
  expect(agentHookTransition(saved.result, { nativeChatProviders: { pi: true } }).patch).toEqual({})
})

it('allows a committed CLI switch to finish after switching back to Chat and removes only its row', async () => {
  const store = chatStore()
  const command = join(home.path, process.platform === 'win32' ? 'kimi.cmd' : 'kimi')
  writeFileSync(command, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', {
    mode: 0o755
  })
  store.updateSettings({ agentCmdOverrides: { kimi: command, cursor: command } })
  const gate = Promise.withResolvers<void>()
  const startup = serializeManagedAgentHookWork(store.getSettings(), () => gate.promise)
  const committed = Promise.withResolvers<void>()
  const unsubscribe = store.onSettingsChanged((updates) => {
    if (updates.agentStatusHooksEnabled) {
      committed.resolve()
    }
  })
  const install = saveAgentHookEdit(store, { nativeChatProviders: { kimi: false } })
  try {
    await committed.promise
    unsubscribe()
    await saveAgentHookEdit(store, { nativeChatProviders: {} })
  } finally {
    gate.resolve()
  }
  await startup
  expect((await install).hookResult.statuses).toMatchObject([{ agent: 'kimi', state: 'installed' }])
  const config = join(home.path, '.kimi-code', 'config.toml')
  expect(readFileSync(config, 'utf8')).toContain('orca-managed-kimi-hooks')
  expect(existsSync(join(home.path, '.cursor', 'hooks.json'))).toBe(false)
  writeFileSync(config, 'model = "keep"\n')
  await saveAgentHookEdit(store, {}, { agent: 'kimi', enabled: true })
  expect(readFileSync(config, 'utf8')).toContain('orca-managed-kimi-hooks')
  await saveAgentHookEdit(store, {}, { agent: 'kimi', enabled: false })
  expect(
    existsSync(config) && readFileSync(config, 'utf8').includes('orca-managed-kimi-hooks')
  ).toBe(false)
})

it('preserves offline status membership and clears stale choices in the same master write', async () => {
  const store = chatStore()
  await saveAgentHookEdit(store, {}, { agent: 'pi', enabled: true })
  await closeTestStores()
  const location = {
    dataFile: dataFile(),
    databaseFile: profileStateDatabaseFile(testState.dir),
    profileId: 'persistence-test'
  }
  expect(readAgentHookSettingsFromProfileState(location).agentHookAdmission).toEqual({
    version: 3,
    phase: 'settled',
    selectedHookIds: ['pi']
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
