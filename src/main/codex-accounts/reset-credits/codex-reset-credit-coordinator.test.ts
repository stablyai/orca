import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { AsyncProfileStateAuthority } from '../../persistence/loading-store/profile-writing/profile-state-authority'
import { Store } from '../../persistence/loading-store/store'
import {
  chatgptAuth,
  createFakeAppServerChild
} from '../../rate-limits/providers/codex/codex-app-server-usage.test-fixture'
import { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import {
  createCodexAccountRecord,
  createManagedAuth,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from '../runtime-home/runtime-home-service-test-harness'
import { CodexRuntimeHomeService } from '../runtime-home-service'
import { CodexAccountService } from '../service'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('../../worker-thread-child-process/worker-thread-child-process', () => ({
  spawnProcessOnWorkerThread: spawn
}))
vi.mock(import('node:os'), async (importOriginal) => ({
  ...(await importOriginal()),
  homedir: () => testState.fakeHomeDir
}))

const DAY_SECONDS = 24 * 60 * 60
const NOW_SECONDS = Date.UTC(2026, 0, 1) / 1000

beforeEach(() => {
  vi.useFakeTimers({ now: NOW_SECONDS * 1000, toFake: ['Date'] })
  setupRuntimeHomeTest()
  installFakeAppEnvironment({ getPath: () => testState.userDataDir })
})
afterEach(() => {
  vi.useRealTimers()
  teardownRuntimeHomeTest()
})

function createProfileStore(): Store {
  const home = createManagedAuth(
    testState.userDataDir,
    'work',
    chatgptAuth(NOW_SECONDS + DAY_SECONDS)
  )
  const state = getDefaultPersistedState(testState.fakeHomeDir)
  state.settings.codexManagedAccounts = [
    createCodexAccountRecord('work', 'work@example.test', 'acct', home)
  ]
  state.settings.activeCodexManagedAccountIdsByRuntime = { host: 'work', wsl: {} }
  const done = async (): Promise<void> => {}
  return new Store({
    dataFile: join(testState.userDataDir, 'orca-data.json'),
    skipLayoutOwnerLoadRepairs: true,
    profileStateAuthority: {
      asynchronous: true,
      readSerializedState: () => JSON.stringify(state),
      assertWritable: () => {},
      abort: done,
      assertCurrentRevision: done,
      writeSerializedDomains: done,
      writeSerializedAutomationRuns: done,
      writeAutomationRunsPatch: done,
      writeSerializedState: done,
      writeCompleteSerializedDomains: done,
      quarantineDatabase: () => {
        throw new Error('unused')
      },
      close: done
    } satisfies AsyncProfileStateAuthority
  })
}

async function startOrca(store: Store): Promise<CodexAccountService> {
  const rateLimits = new RateLimitService()
  const runtimeHome = new CodexRuntimeHomeService(store)
  rateLimits.setCodexHomePathResolver((target) => runtimeHome.prepareForRateLimitFetch(target))
  await rateLimits.refreshForCodexAccountChange(null, { runtime: 'host', wslDistro: null })
  return new CodexAccountService(store, rateLimits, runtimeHome)
}

it('names the reset the offer announced, and the same one again after a restart and a lost answer', async () => {
  const credits = [
    {
      id: 'in-25-days',
      status: 'available',
      grantedAt: NOW_SECONDS,
      expiresAt: NOW_SECONDS + 25 * DAY_SECONDS
    },
    {
      id: 'in-3-days',
      status: 'available',
      grantedAt: NOW_SECONDS,
      expiresAt: NOW_SECONDS + 3 * DAY_SECONDS
    },
    {
      id: 'in-12-days',
      status: 'available',
      grantedAt: NOW_SECONDS,
      expiresAt: NOW_SECONDS + 12 * DAY_SECONDS
    }
  ]
  const requests: unknown[] = []
  spawn.mockImplementation(() =>
    createFakeAppServerChild(({ id, method, params }, emitStdout, emitClose) => {
      const reply = (result: unknown) => emitStdout(JSON.stringify({ jsonrpc: '2.0', id, result }))
      if (method === 'initialize') {
        reply({})
      } else if (method === 'account/rateLimits/read') {
        reply({
          rateLimits: { planType: 'plus', primary: { usedPercent: 100, windowDurationMins: 300 } },
          rateLimitResetCredits: { availableCount: credits.length, credits }
        })
      } else if (method === 'account/rateLimitResetCredit/consume') {
        requests.push(params)
        if (requests.length === 1) {
          emitClose(1, null)
        } else if (requests.length === 2) {
          credits.splice(1, 1)
          emitClose(1, null)
        } else {
          reply({ outcome: 'alreadyRedeemed' })
        }
      }
    })
  )
  const store = createProfileStore()

  const beforeRestart = await startOrca(store)
  await expect(beforeRestart.consumeCurrentRateLimitResetCredit()).rejects.toThrow('exit code 1')
  const afterRestart = await startOrca(store)
  await expect(afterRestart.consumeCurrentRateLimitResetCredit()).rejects.toThrow('exit code 1')
  const { outcome } = await afterRestart.consumeCurrentRateLimitResetCredit()

  expect(outcome).toBe('alreadyRedeemed')
  const { idempotencyKey } = store.getCodexResetCreditAttemptLedger().attempts[0]
  expect(requests).toEqual([
    { idempotencyKey, creditId: 'in-3-days' },
    { idempotencyKey, creditId: 'in-3-days' },
    { idempotencyKey, creditId: 'in-3-days' }
  ])
})
