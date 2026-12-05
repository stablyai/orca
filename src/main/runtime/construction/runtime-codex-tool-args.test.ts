import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment
} from '../../../shared/app-lifecycle/app-environment'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import { newBotRecord } from '../../bots/bot-new-record'

vi.mock('electron', () => ({
  app: {
    getPath: () => directory,
    getAppPath: () => directory,
    getVersion: () => '0.0.0-test',
    isPackaged: false
  },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))

const directory = mkdtempSync(join(tmpdir(), 'orca-runtime-codex-args-'))
const previousEnvironment = hasAppEnvironment() ? getAppEnvironment() : null
setAppEnvironment({
  getPath: () => directory,
  getAppPath: () => directory,
  getVersion: () => '0.0.0-test',
  isPackaged: () => false,
  onWillQuit: () => {},
  exit: () => {
    throw new Error('Unexpected runtime exit')
  },
  getAppMetrics: () => []
})
const { Store } = await import('../../persistence/loading-store/store')
const { createSqliteTestStore, closeTestStores } =
  await import('../../persistence/persistence-test-harness')
const { OrcaRuntimeService } = await import('../orca-runtime')
let runtime: InstanceType<typeof OrcaRuntimeService> | undefined
let stopListening: (() => void) | undefined

afterAll(async () => {
  stopListening?.()
  runtime?.botItems.dispose()
  vi.clearAllTimers()
  vi.useRealTimers()
  await closeTestStores()
  if (previousEnvironment) {
    setAppEnvironment(previousEnvironment)
  }
  rmSync(directory, { recursive: true, force: true })
})

it('publishes both tool invalidation notices for Arguments A to B and back through the real runtime', async () => {
  const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
  const argsA = '-c model="profile-a"'
  const argsB = '-c model="profile-b"'
  store.updateSettings({ agentDefaultArgs: { codex: argsA } })
  store.saveBot({
    ...newBotRecord({ name: 'Arguments watcher', agent: 'codex' }, 0),
    folder: 'arguments-watcher',
    folderWorkspaceId: 'arguments-watcher-home'
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  runtime = new OrcaRuntimeService(store)
  expect(runtime.bots.list()).toHaveLength(1)
  const notices: RuntimeClientEvent[] = []
  const settingsChanges: RuntimeClientEvent[] = []
  stopListening = runtime.onClientEvent(
    (event) => {
      if (event.type === 'settingsChanged') {
        settingsChanges.push(event)
      }
      if (event.type === 'botsChanged' || event.type === 'mcpServersChanged') {
        notices.push(event)
      }
    },
    { consumesTerminalSideEffects: false }
  )
  for (const codex of [argsB, argsA]) {
    store.updateSettings({ agentDefaultArgs: { codex } }, { notifyListeners: true })
    await vi.advanceTimersByTimeAsync(500)
    expect(settingsChanges).toEqual([{ type: 'settingsChanged', keys: ['agentDefaultArgs'] }])
    expect(notices).toEqual([
      { type: 'mcpServersChanged' },
      { type: 'botsChanged', kinds: ['settings'] }
    ])
    notices.length = 0
    settingsChanges.length = 0
  }
})
