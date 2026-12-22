// @orca-isolated-worker The billed-turn hold intentionally lasts until process exit.
import { realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import * as delay from '../../../shared/concurrency/abort-aware-delay'
import * as nativeUsage from '../../antigravity/native-account-usage-reading'
import * as isolation from '../../antigravity/profiles/agy-isolation-capability'
import { profileAccounts } from '../../antigravity/profiles/antigravity-profile-accounts'
import { antigravityProfileDir } from '../../antigravity/profiles/antigravity-profile-paths'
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

it.skipIf(process.platform !== 'linux')(
  'keeps imported readings fresh and skips unsupported logins on open',
  async () => {
    const { service, run, recorder } = await setup(3)
    const updatedAt = Date.now()
    const rateLimits = {
      provider: 'antigravity',
      status: 'ok',
      session: { usedPercent: 20, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: null,
      error: null,
      updatedAt
    } as const
    await profileAccounts().edit(({ accounts }) => ({
      accounts: [
        { ...accounts[0]!, usage: [{ target: host, rateLimits, source: 'active' }] },
        { ...accounts[1]!, authMethod: 'future', subject: null },
        { ...accounts[2]!, usage: [{ target: host, rateLimits, source: 'active' }] }
      ]
    }))
    await service.syncAntigravityAccountsSnapshot(host)
    expect((await service.getState()).antigravity).toMatchObject({
      session: { usedPercent: 20 },
      usageMetadata: { readingAccount: { accountId: 'a0' } }
    })
    await service.fetchInactiveAntigravityAccountsOnOpen()
    expect(run).not.toHaveBeenCalled()
    expect((await recorder.readSnapshot(host)).accounts[2]?.rateLimits?.updatedAt).toBe(updatedAt)
  }
)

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

it('rejects a delayed earlier active read from restoring stale needsReauth after inactive reauth', async () => {
  const { runner, select, accounts, data } = await profiles(2)
  accounts[1]!.needsReauth = true
  await select('a0', 'stale-start')
  vi.spyOn(program, 'prepareHostAntigravityRunner').mockResolvedValue(runner)
  const service = new Service()
  const recorder = createAntigravityAccountUsageRecorder()
  service.setAntigravityAccountUsageRecorder(recorder)
  await service.syncAntigravityAccountsSnapshot(host)
  expect((await service.getState()).antigravityAccounts?.[1]?.needsReauth).toBe(true)

  const staleSnap = await recorder.readSnapshot(host)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  vi.spyOn(recorder, 'readSnapshot').mockImplementationOnce(async () => {
    started.resolve()
    await release.promise
    return staleSnap
  })
  let runCalled = false
  let needsReauthDuringFetch: boolean | undefined = true
  const originalRun = runner.run.bind(runner)
  vi.spyOn(runner, 'run').mockImplementationOnce(async (...args) => {
    runCalled = true
    // Runs right after beginAntigravityAccountRead publishes, before finish can repair rows.
    needsReauthDuringFetch = (await service.getState()).antigravityAccounts?.[1]?.needsReauth
    return originalRun(...args)
  })

  const activePoll = service.poll()
  await started.promise

  accounts[1]!.needsReauth = false
  await select('a0', 'reauth-cleared')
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
      save: async () => {}
    }
  )
  await signInHost.signedIn('signIn')
  await vi.waitFor(async () => {
    expect((await service.getState()).antigravityAccounts?.[1]?.needsReauth).toBeUndefined()
  })

  release.resolve()
  await activePoll
  expect(runCalled).toBe(true)
  expect(needsReauthDuringFetch).toBeUndefined()
  expect((await service.getState()).antigravityAccounts?.[1]?.needsReauth).toBeUndefined()
})

it('publishes inactive reauth without reading active tokens or prompt-free external credentials', async () => {
  const { runner, select, accounts, data } = await profiles(2)
  accounts[1]!.needsReauth = true
  await select('a0', 'missing-active-token')
  vi.spyOn(program, 'prepareHostAntigravityRunner').mockResolvedValue(runner)
  const service = new Service()
  const recorder = createAntigravityAccountUsageRecorder()
  service.setAntigravityAccountUsageRecorder(recorder)
  await service.syncAntigravityAccountsSnapshot(host)
  expect((await service.getState()).antigravityAccounts?.[1]?.needsReauth).toBe(true)

  // Delete active account a0's managed token file so readManagedLogin would throw if invoked.
  await rm(join(antigravityProfileDir(data, 'a0'), 'antigravity-cli', 'antigravity-oauth-token'))
  accounts[1]!.needsReauth = false
  await select('a0', 'b-reauthed-while-a-unreadable')
  await service.syncAntigravityAccountsSnapshot(host, { accountListOnly: true })
  expect((await service.getState()).antigravityAccounts?.[1]?.needsReauth).toBeUndefined()

  // Switch to System default and verify inactive reauth never invokes resolvePromptFreeLogin.
  const promptFreeSpy = vi.spyOn(nativeUsage, 'resolvePromptFreeLogin')
  await profileAccounts(data).select(null)
  accounts[1]!.needsReauth = true
  await select(null, 'sys-default-needs-reauth')
  await service.syncAntigravityAccountsSnapshot(host, { accountListOnly: true })
  expect((await service.getState()).antigravityAccounts?.[1]?.needsReauth).toBe(true)

  accounts[1]!.needsReauth = false
  await select(null, 'sys-default-cleared')
  await service.syncAntigravityAccountsSnapshot(host, { accountListOnly: true })
  expect((await service.getState()).antigravityAccounts?.[1]?.needsReauth).toBeUndefined()
  expect(promptFreeSpy).not.toHaveBeenCalled()
})

it.each([
  ['older-first', false],
  ['older-first', true],
  ['newer-first', false],
  ['newer-first', true]
] as const)(
  'orders overlapping account syncs by request sequence (%s, otherRowChanged=%s)',
  async (order, otherRowChanged) => {
    const { runner, data } = await profiles(2)
    const store = profileAccounts(data)
    await store.edit((state) => ({
      accounts: state.accounts.map((a) => (a.id === 'a1' ? { ...a, needsReauth: true } : a))
    }))
    vi.spyOn(program, 'prepareHostAntigravityRunner').mockResolvedValue(runner)
    const service = new Service()
    const recorder = createAntigravityAccountUsageRecorder()
    service.setAntigravityAccountUsageRecorder(recorder)
    await service.syncAntigravityAccountsSnapshot(host)
    expect((await service.getState()).antigravityAccounts?.[1]?.needsReauth).toBe(true)

    if (otherRowChanged) {
      await store.edit((state) => ({
        accounts: state.accounts.map((a) =>
          a.id === 'a0' ? { ...a, displayName: 'OlderName' } : a
        )
      }))
    }

    const readList = recorder.readAccountListSnapshot!.bind(recorder)
    const olderRead = Promise.withResolvers<void>()
    const releaseOlder = Promise.withResolvers<void>()
    const newerRead = Promise.withResolvers<void>()
    const releaseNewer = Promise.withResolvers<void>()
    vi.spyOn(recorder, 'readAccountListSnapshot')
      .mockImplementationOnce(async (target) => {
        const rows = await readList(target)
        olderRead.resolve()
        await releaseOlder.promise
        return rows
      })
      .mockImplementationOnce(async (target) => {
        const rows = await readList(target)
        newerRead.resolve()
        await releaseNewer.promise
        return rows
      })

    const olderSync = service.syncAntigravityAccountsSnapshot(host)
    await olderRead.promise

    await store.edit((state) => ({
      accounts: state.accounts.map((a) =>
        a.id === 'a1'
          ? { ...a, needsReauth: false }
          : otherRowChanged
            ? { ...a, displayName: 'NewerName' }
            : a
      )
    }))
    const newerSync = service.syncAntigravityAccountsSnapshot(host, { accountListOnly: true })
    await newerRead.promise

    if (order === 'older-first') {
      releaseOlder.resolve()
      await olderSync
      releaseNewer.resolve()
      await newerSync
    } else {
      releaseNewer.resolve()
      await newerSync
      releaseOlder.resolve()
      await olderSync
    }

    const rows = (await service.getState()).antigravityAccounts
    expect(rows?.find((row) => row.accountId === 'a1')?.needsReauth).toBeUndefined()
    if (otherRowChanged) {
      expect(rows?.find((row) => row.accountId === 'a0')?.displayName).toBe('NewerName')
    }
  }
)

it('suppresses mixed billed usage and blocks future polls', async () => {
  const { service, run, recorder } = await setup()
  run.mockResolvedValue(output(`${output().stdout}\n{"num_turns":1}`))
  await service.poll()
  expect((await recorder.readSnapshot(host)).accounts[0]?.rateLimits).toBeNull()
  await service.refreshAntigravity()
  expect(run).toHaveBeenCalledTimes(1)
})
