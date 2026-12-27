import { writeFileSync } from 'node:fs'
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
  getSystemCodexAuthPath,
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

function createProfileStore(activeAccountId: string | null = 'work'): Store {
  const home = createManagedAuth(
    testState.userDataDir,
    'work',
    chatgptAuth(NOW_SECONDS + DAY_SECONDS)
  )
  const state = getDefaultPersistedState(testState.fakeHomeDir)
  state.settings.codexManagedAccounts = [
    createCodexAccountRecord('work', 'work@example.test', 'acct', home)
  ]
  state.settings.activeCodexManagedAccountIdsByRuntime = { host: activeAccountId, wsl: {} }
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

function createCredit(id: string, daysLeft: number) {
  return {
    id,
    status: 'available',
    grantedAt: NOW_SECONDS,
    expiresAt: NOW_SECONDS + daysLeft * DAY_SECONDS
  }
}

function serveCodex(
  credits: ReturnType<typeof createCredit>[],
  consume: (params: unknown) => { outcome: string } | 'crash'
): void {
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
        const answer = consume(params)
        if (answer === 'crash') {
          emitClose(1, null)
        } else {
          reply(answer)
        }
      }
    })
  )
}

it('names the reset that expires first, and the same one after a restart reorders a tie and an answer is lost', async () => {
  const credits = [
    createCredit('in-25-days', 25),
    createCredit('in-3-days-b', 3),
    createCredit('in-3-days-a', 3),
    createCredit('in-12-days', 12)
  ]
  const requests: unknown[] = []
  serveCodex(credits, (params) => {
    requests.push(params)
    if (requests.length === 1) {
      credits.reverse()
      return 'crash'
    }
    if (requests.length === 2) {
      credits.splice(1, 1)
      return 'crash'
    }
    return { outcome: 'alreadyRedeemed' }
  })
  const store = createProfileStore()

  const beforeRestart = await startOrca(store)
  await expect(beforeRestart.consumeCurrentRateLimitResetCredit()).rejects.toThrow('exit code 1')
  const afterRestart = await startOrca(store)
  await expect(afterRestart.consumeCurrentRateLimitResetCredit()).rejects.toThrow('exit code 1')
  const { outcome } = await afterRestart.consumeCurrentRateLimitResetCredit()

  expect(outcome).toBe('alreadyRedeemed')
  const { idempotencyKey } =
    store.parts.codexResetCredits.getCodexResetCreditAttemptLedger().attempts[0]
  expect(requests).toEqual([
    { idempotencyKey, creditId: 'in-3-days-a' },
    { idempotencyKey, creditId: 'in-3-days-a' },
    { idempotencyKey, creditId: 'in-3-days-a' }
  ])
})

it('names a reset that is still left when a System default request waited behind another one', async () => {
  writeFileSync(getSystemCodexAuthPath(), chatgptAuth(NOW_SECONDS + DAY_SECONDS))
  const credits = [createCredit('in-12-days', 12), createCredit('in-3-days', 3)]
  const requests: unknown[] = []
  serveCodex(credits, (params) => {
    requests.push(params)
    credits.pop()
    return { outcome: 'reset' }
  })
  const orca = await startOrca(createProfileStore(null))

  await Promise.all([
    orca.consumeCurrentRateLimitResetCredit(),
    orca.consumeCurrentRateLimitResetCredit()
  ])

  expect(requests).toEqual([
    expect.objectContaining({ creditId: 'in-3-days' }),
    expect.objectContaining({ creditId: 'in-12-days' })
  ])
})
