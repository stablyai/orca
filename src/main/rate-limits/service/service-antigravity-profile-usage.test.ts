// @orca-isolated-worker The billed-turn hold intentionally lasts until process exit.
import { realpath } from 'node:fs/promises'
import { beforeEach, expect, it, vi } from 'vitest'
import * as delay from '../../../shared/concurrency/abort-aware-delay'
import * as isolation from '../../antigravity/profiles/agy-isolation-capability'
import { createAntigravityAccountUsageRecorder } from '../providers/antigravity/antigravity-account-usage'
import * as inactive from '../providers/antigravity/antigravity-inactive-account-usage'
import * as program from '../providers/antigravity/antigravity-usage-host-program'
import {
  profiles,
  output,
  host
} from '../providers/antigravity/antigravity-profile-usage.test-fixture'
import { sameAntigravityAccountList } from './antigravity-reading-fetch'
import { createAgySignInHost } from '../../runtime/rpc/methods/accounts/agy-sign-in-host'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RateLimitService } from './rate-limit-service'

class Service extends RateLimitService {
  poll() {
    return this.fetchAntigravityOnly()
  }
  cancel() {
    this.abortAntigravityUsageFetch()
  }
}
beforeEach(async () => {
  vi.spyOn(isolation, 'probeAgyIsolationCapability').mockResolvedValue({
    status: 'supported',
    binaryPath: await realpath(process.execPath),
    version: '1.5.22',
    supportsUnified: false
  })
  vi.spyOn(inactive, 'sweepStaleInactiveAntigravityHomes').mockResolvedValue()
})

async function setup(size = 2) {
  const { runner, select } = await profiles(size)
  vi.spyOn(program, 'prepareHostAntigravityRunner').mockResolvedValue(runner)
  const service = new Service()
  const recorder = createAntigravityAccountUsageRecorder()
  service.setAntigravityAccountUsageRecorder(recorder)
  const run = vi.spyOn(runner, 'run')
  return { service, select, run, recorder }
}

it('holds a challenged login through automatic switch retries until user refresh', async () => {
  const { service, select, run } = await setup()
  run.mockImplementationOnce(async () => {
    await select('a1', 'away')
    await select('a0', 'back')
    return { ...output(''), code: 1, stderr: 'Authentication required. Please visit the URL' }
  })
  await service.poll()
  expect(run).toHaveBeenCalledTimes(1)
  await service.refreshForAntigravityAccountChange(host, { awaitFetch: true })
  expect(run).toHaveBeenCalledTimes(1)
  expect((await service.refreshAntigravity()).antigravity?.status).toBe('ok')
  expect(run).toHaveBeenCalledTimes(2)
})

it.skipIf(process.platform !== 'linux')(
  'drops a pending batch cancelled during stagger',
  async () => {
    const { service, recorder, run } = await setup(3)
    vi.spyOn(delay, 'delayUnlessAborted').mockImplementationOnce(async () => service.cancel())
    await service.fetchInactiveAntigravityAccountsOnOpen()
    expect(run).toHaveBeenCalledTimes(1)
    expect((await recorder.readSnapshot(host)).accounts[1]?.rateLimits).toBeNull()
  }
)

it.skipIf(process.platform !== 'linux').each([
  [true, 60000],
  [false, 300000]
] as const)('retains the active read floor after a switch with force=%s', async (force, floor) => {
  const { service, select, run } = await setup()
  const start = 1_800_000_000_000
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
  await service.poll()
  expect(run).toHaveBeenCalledTimes(1)
  await select('a1', 'away')
  for (const elapsed of [1000, floor - 1, floor]) {
    clock.mockReturnValue(start + elapsed)
    await service.fetchInactiveAntigravityAccountsOnOpen(force)
    expect(run).toHaveBeenCalledTimes(elapsed === floor ? 2 : 1)
  }
})

it('suppresses mixed billed usage and blocks future polls', async () => {
  const { service, run, recorder } = await setup()
  run.mockResolvedValue(output(`${output().stdout}\n{"num_turns":1}`))
  await service.poll()
  expect((await recorder.readSnapshot(host)).accounts[0]?.rateLimits).toBeNull()
  await service.refreshAntigravity()
  expect(run).toHaveBeenCalledTimes(1)
})

it('emits needsReauth in profile snapshots and publishes inactive reauth updates without polling active quota', async () => {
  const { runner, select, accounts, data } = await profiles(2)
  accounts[1]!.needsReauth = true
  await select('a0', 'reauth-needed')
  vi.spyOn(program, 'prepareHostAntigravityRunner').mockResolvedValue(runner)
  const run = vi.spyOn(runner, 'run')
  const service = new Service()
  const recorder = createAntigravityAccountUsageRecorder()
  service.setAntigravityAccountUsageRecorder(recorder)

  const beforeSnap = await recorder.readSnapshot(host)
  expect(beforeSnap.accounts).toEqual([
    expect.objectContaining({ accountId: 'a0', active: true, selected: true }),
    expect.objectContaining({ accountId: 'a1', active: false, selected: false, needsReauth: true })
  ])
  expect(beforeSnap.accounts[0]?.needsReauth).toBeUndefined()

  await service.syncAntigravityAccountsSnapshot(host)
  expect((await service.getState()).antigravityAccounts?.[1]?.needsReauth).toBe(true)

  const cleared = beforeSnap.accounts.map((row) =>
    row.accountId === 'a1' ? { ...row, needsReauth: undefined } : row
  )
  const explicitFalse = beforeSnap.accounts.map((row) =>
    row.accountId === 'a1' ? { ...row, needsReauth: false } : row
  )
  expect(sameAntigravityAccountList(beforeSnap.accounts, cleared)).toBe(false)
  expect(sameAntigravityAccountList(beforeSnap.accounts, explicitFalse)).toBe(false)
  expect(sameAntigravityAccountList(cleared, explicitFalse)).toBe(true)

  const refreshSpy = vi.spyOn(service, 'refreshForAntigravityAccountChange')
  const pushed: (boolean | undefined)[] = []
  const pushedDone = Promise.withResolvers<void>()
  const unsubscribe = service.onStateChange(({ rateLimits }) => {
    const a1 = rateLimits.antigravityAccounts?.find((row) => row.accountId === 'a1')
    pushed.push(a1?.needsReauth)
    if (a1 && !a1.needsReauth) {
      pushedDone.resolve()
    }
  })

  try {
    accounts[1]!.needsReauth = false
    await select('a0', 'reauth-fixed')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only getUsageRateLimits is invoked on inactive signedIn.
    const runtime = { getUsageRateLimits: () => service } as unknown as OrcaRuntimeService
    const signInHost = createAgySignInHost(
      runtime,
      { readReplacing: () => null, clear: () => {}, saveCurrent: async () => {} },
      'signIn',
      {
        userDataDir: data,
        inactive: true,
        read: async () => undefined,
        verifyIdentity: async () => null,
        save: async () => {}
      }
    )
    await signInHost.signedIn('signIn')
    await pushedDone.promise
  } finally {
    unsubscribe()
  }

  expect(pushed.at(-1)).toBeUndefined()
  expect((await service.getState()).antigravityAccounts?.[1]?.needsReauth).toBeUndefined()
  expect(refreshSpy).not.toHaveBeenCalled()
  expect(run).not.toHaveBeenCalled()
})
