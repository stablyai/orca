import type * as NodeOs from 'node:os'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { cursorHookService } from '../../cursor/hook-service'
import { kimiHookService } from '../../kimi/hook-service'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState
} from '../../persistence/persistence-test-harness'
import { setAgentHookRow } from './agent-hook-enable-result'
import { saveAgentHookEdit } from './agent-hook-settings-transition'
import * as controls from './managed-agent-hook-controls'
import { reconcileStartupManagedAgentHooks } from './managed-agent-hook-startup'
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

it('a later on wins over an unfinished off', async () => {
  const store = installedKimiStore()
  expect(cursorHookService.install().state).toBe('installed')
  // Cut off removal right after the switch-off commits to disk.
  vi.spyOn(controls, 'applyAgentStatusHooksEnabled').mockResolvedValueOnce([])
  const off = await saveAgentHookEdit(store, { agentStatusHooksEnabled: false })
  await off.hookResult
  expect(readPersistedState().settings.agentHookRemovalPending).toContain('kimi')
  expect(readPersistedState().settings.agentHookRemovalPending).toContain('cursor')
  expect(kimiHookService.getStatus().state).toBe('installed')
  expect(cursorHookService.getStatus().state).toBe('installed')

  // Turning kimi back on before restart clears only kimi from the pending list.
  expect(await setAgentHookRow(store, { agents: ['kimi'], enabled: true })).toEqual([])
  expect(readPersistedState().settings.agentHookRemovalPending).not.toContain('kimi')
  expect(readPersistedState().settings.agentHookRemovalPending).toContain('cursor')

  // Next start finishes removing cursor (still off) and keeps kimi (now on).
  await reconcileStartupManagedAgentHooks({
    getSettings: () => store.getSettings(),
    clearPendingRemovals: (agents) => controls.clearAgentHookRemovalPending(store, agents),
    isQuitting: () => false,
    shouldHydrateShellPath: false
  })
  expect(kimiHookService.getStatus().state).toBe('installed')
  expect(cursorHookService.getStatus().state).toBe('not_installed')
  expect(readPersistedState().settings.agentHookRemovalPending).toBeUndefined()
})
