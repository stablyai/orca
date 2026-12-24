import type * as NodeOs from 'node:os'
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cursorHookService } from '../../cursor/hook-service'
import { kimiHookService } from '../../kimi/hook-service'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState
} from '../../persistence/persistence-test-harness'
import { putBackFailedSwitchOff, readAgentHookRows } from './agent-hook-enable-result'
import { prepareAgentHookEdit, saveAgentHookEdit } from './agent-hook-settings-transition'
import { noteAgentHookSettingsEdit } from './first-cli-launch-hook-notice'
import { serializeManagedAgentHookWork } from './managed-agent-hook-controls'
import { reconcileStartupManagedAgentHooks } from './managed-agent-hook-startup'

const home = vi.hoisted(() => ({ path: '' }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeOs>()),
  homedir: () => home.path
}))

beforeEach(() => {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'orca-hook-switch-off-'))
  testState.dir = dir.path
  home.path = dir.path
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

/** The Settings switch-off, through the saved choice, the removal and the put-back. */
async function switchOffInSettings(
  store: ReturnType<typeof createStore>,
  whenRemoved?: () => Promise<unknown>
) {
  const edit = { agentStatusHooksEnabled: false }
  const hooks = prepareAgentHookEdit(store, edit)
  const { before, result, hookResult } = hooks.finish(
    await store.updateSettingsAndFlush(edit, { deriveUpdates: hooks.deriveUpdates })
  )
  const reported: string[][] = []
  const done = hookResult.then((statuses) =>
    noteAgentHookSettingsEdit(
      store,
      before,
      result
    )(statuses, async (notice) => {
      await whenRemoved?.()
      if ((await putBackFailedSwitchOff(store, result, notice)) && notice.kind === 'settled') {
        reported.push(notice.failed.map(({ agent }) => agent))
      }
    })
  )
  return { saved: result.agentStatusHooksEnabled, reported, done }
}

it('puts a failed switch-off back on with only the agents whose hooks are left', async () => {
  let store = createStore()
  const command = join(home.path, process.platform === 'win32' ? 'kimi.cmd' : 'kimi')
  writeFileSync(command, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', {
    mode: 0o755
  })
  store.updateSettings({
    agentCmdOverrides: { kimi: command, cursor: command, gemini: command },
    agentStatusHooksEnabled: true,
    agentHookAdmission: { version: 3, phase: 'settled' }
  })
  expect(kimiHookService.install().state).toBe('installed')
  expect(cursorHookService.install().state).toBe('installed')
  const config = join(home.path, '.kimi-code', 'config.toml')
  const valid = readFileSync(config, 'utf8')
  const broken = `${valid}\n[broken`
  writeFileSync(config, broken)
  const choice = () => {
    const { agentStatusHooksEnabled, agentHookAdmission } = readPersistedState().settings
    return { agentStatusHooksEnabled, agentHookAdmission }
  }
  const kimiLeft = {
    agentStatusHooksEnabled: true,
    agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['kimi'] }
  }

  const failed = await switchOffInSettings(store)
  expect(failed.saved).toBe(false)
  await failed.done
  expect(failed.reported).toEqual([['kimi']])
  expect(choice()).toEqual(kimiLeft)

  // After a restart nothing removed comes back, and an agent added later stays off.
  await closeTestStores()
  store = createStore()
  await reconcileStartupManagedAgentHooks({
    getSettings: () => store.getSettings(),
    isQuitting: () => false,
    shouldHydrateShellPath: false
  })
  expect(choice()).toEqual(kimiLeft)
  expect(await readAgentHookRows(store, ['kimi', 'cursor', 'gemini'])).toEqual([
    { agent: 'gemini', present: false },
    { agent: 'cursor', present: false },
    { agent: 'kimi', present: true }
  ])

  // A switch-on that lands while the removal runs, or just after it failed, keeps every agent.
  const switchOn = () => saveAgentHookEdit(store, { agentStatusHooksEnabled: true })
  const gate = Promise.withResolvers<void>()
  const busy = serializeManagedAgentHookWork(store.getSettings(), () => gate.promise)
  const stale = await switchOffInSettings(store)
  await switchOn()
  gate.resolve()
  await Promise.all([busy, stale.done])
  const everyAgent = {
    agentStatusHooksEnabled: true,
    agentHookAdmission: { version: 3, phase: 'settled' }
  }
  expect(choice()).toEqual(everyAgent)
  const late = await switchOffInSettings(store, switchOn)
  await late.done
  expect(late.reported).toEqual([])
  expect(choice()).toEqual(everyAgent)

  // Try again after the file is fixed.
  writeFileSync(config, valid)
  const retried = await switchOffInSettings(store)
  await retried.done
  expect(retried.reported).toEqual([[]])
  expect(choice()).toEqual({ ...everyAgent, agentStatusHooksEnabled: false })
  expect(kimiHookService.getStatus().state).toBe('not_installed')
})
