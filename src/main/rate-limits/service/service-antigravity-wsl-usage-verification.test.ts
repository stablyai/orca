import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as agyGate from '../../../shared/shell/launch/agents/agy-shell-function'
import { credential } from '../../antigravity/native-account-test-fixtures'
import * as usageFetcher from '../providers/antigravity/antigravity-usage-fetcher'
import { okUsageEnvelope } from '../providers/antigravity/antigravity-usage-fetcher.test-fixture'
import { createDirectHost } from './service-antigravity-accounts.test-fixture'
import {
  email,
  host,
  setupWslUsage,
  ubuntu,
  vaultStates
} from './service-antigravity-wsl-empty-vault.test-fixture'

const execute = promisify(execFile)

it.skipIf(process.platform !== 'linux').each(vaultStates)(
  'reads the preferred WSL home and leaves both homes untouched with the %s vault',
  async (vault) => {
    const { service, dir, guest, published } = await setupWslUsage(vault)
    const distroHome = join(dir, 'default-home')
    const loginHome = join(dir, 'login-home')
    const displaced = '.antigravity-oauth-token.displaced.probe'
    const cli = '.gemini/antigravity-cli'
    for (const [home, login] of [
      [distroHome, 'alice'],
      [loginHome, 'bob']
    ]) {
      const credentials = join(home, cli)
      mkdirSync(credentials, { recursive: true })
      writeFileSync(
        join(credentials, 'antigravity-oauth-token'),
        credential(login, 1, email(login)),
        {
          mode: 0o600
        }
      )
      writeFileSync(join(credentials, displaced), login)
    }
    const bin = join(dir, 'bin')
    const scan = join(dir, 'scan')
    mkdirSync(bin)
    writeFileSync(join(bin, 'find'), '#!/bin/sh\nprintf scanned > "$SCAN"\n', { mode: 0o700 })
    guest.mockImplementation(async (spec) => {
      const home = spec.loginPath === 'preferred' ? loginHome : distroHome
      const result = { code: 0, stdout: '', stderr: '', timedOut: false, environmentResolved: true }
      if (spec.script) {
        const { stdout } = await execute('/bin/sh', ['-c', spec.script], {
          env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, SCAN: scan }
        })
        return { ...result, stdout }
      }
      return {
        ...result,
        stdout:
          spec.args?.[0] === '--version'
            ? '1.5.22'
            : okUsageEnvelope(home === loginHome ? 0.3 : 0.8)
      }
    })
    const { antigravity } = await service.refreshAntigravity()
    expect
      .soft(antigravity?.usageMetadata?.authProvenance)
      .toBe('wsl:ubuntu:email:bob@example.test')
    expect(published).toEqual([70])
    expect.soft(existsSync(scan)).toBe(false)
    expect.soft(existsSync(join(distroHome, cli, displaced))).toBe(true)
    expect(readFileSync(join(loginHome, cli, displaced), 'utf8')).toBe('bob')
    expect(guest).toHaveBeenCalledTimes(5)
  }
)

it.each(vaultStates)(
  'drops quota during a concurrent account save with the %s vault',
  async (vault) => {
    const { service, account, path, controls, usage, vaultWrite, published } =
      await setupWslUsage(vault)
    const saveGate = Promise.withResolvers<void>()
    vaultWrite.mockImplementation(async (value) => {
      await saveGate.promise
      writeFileSync(path, JSON.stringify(value))
    })
    let save: ReturnType<typeof account.addCurrentAccount> | undefined
    controls.onUsage = () => {
      if (!save) {
        controls.login = 'bob'
        save = account.addCurrentAccount()
      }
    }
    try {
      await service.refreshAntigravity()
      expect.soft(published).toEqual([])
      expect(usage).toHaveBeenCalledTimes(2)
    } finally {
      saveGate.resolve()
      expect((await save)?.accounts).toEqual([expect.objectContaining({ email: email('bob') })])
    }
  }
)

it.each(['sample fails', 'finish fails'] as const)(
  'drops old quota when the first %s',
  async (failure) => {
    const { service, controls, identity, usage, vaultRead, published } =
      await setupWslUsage('empty')
    if (failure === 'sample fails') {
      identity.mockImplementationOnce(() => {
        throw new Error('transient guest failure')
      })
    }
    controls.onUsage = () => {
      if (failure === 'finish fails' && controls.login === 'alice') {
        vaultRead.mockRejectedValueOnce(new Error('transient vault failure'))
      }
      controls.login = 'bob'
    }
    await service.refreshAntigravity()
    expect.soft(published).toEqual([70])
    expect(usage).toHaveBeenCalledTimes(2)
  }
)

it('drops secondary WSL quota when only the default-home identity can be read', async () => {
  const { service, controls } = await setupWslUsage('empty', host)
  controls.identityEnvironmentResolved = false
  expect(await service.readAntigravityUsageForTarget(ubuntu)).toEqual({
    reading: null,
    accounts: [],
    switched: true
  })
})

it('drops usage that fell back to the default home after successful preflight', async () => {
  const { service, controls, published, usage } = await setupWslUsage('empty')
  controls.usageEnvironmentResolved = false
  await service.refreshAntigravity()
  expect(published).toEqual([])
  expect(usage).toHaveBeenCalledTimes(1)
})

it('drops unresolved WSL fallback quota for a saved account without writing its vault cache', async () => {
  const { service, account, path, controls, usage, vaultWrite, published } =
    await setupWslUsage('empty')
  vaultWrite.mockImplementation(async (value) => {
    writeFileSync(path, JSON.stringify(value))
  })
  controls.login = 'bob'
  await account.addCurrentAccount()
  await service.syncAntigravityAccountsSnapshot()
  vaultWrite.mockClear()
  controls.usageEnvironmentResolved = false
  usage.mockReturnValue(okUsageEnvelope(0.8))

  const { antigravity } = await service.refreshAntigravity()

  expect.soft(antigravity?.status).toBe('error')
  expect.soft(antigravity?.weekly).toBeNull()
  expect.soft(published).toEqual([])
  expect.soft(usage).toHaveBeenCalledTimes(1)
  expect.soft(vaultWrite).not.toHaveBeenCalled()
  const stored: unknown = JSON.parse(readFileSync(path, 'utf8'))
  expect(stored).toMatchObject({ accounts: [expect.objectContaining({ email: email('bob') })] })
  expect(stored).not.toMatchObject({ accounts: [{ usage: expect.anything() }] })
})

it('latches unsupported WSL runtime on a billed turn even when usage fell back to default home', async () => {
  const distro = 'UbuntuBilledLatch'
  const { service, controls, usage } = await setupWslUsage('empty')
  const sync = vi.spyOn(service, 'syncAntigravityAccountsSnapshot')
  service.setAntigravityFetchTarget({ runtime: 'wsl', wslDistro: distro })
  await sync.mock.results[0]?.value
  controls.usageEnvironmentResolved = false
  usage.mockReturnValue(JSON.stringify({ status: 'SUCCESS', denied_actions: ['read_file'] }))

  const first = await service.refreshAntigravity()
  const { isAntigravityUsageRuntimeUnsupported } =
    await import('../providers/antigravity/antigravity-usage-fetcher')
  expect.soft(first.antigravity?.status).toBe('unavailable')
  expect.soft(isAntigravityUsageRuntimeUnsupported(`wsl:${distro.toLowerCase()}`)).toBe(true)

  const second = await service.refreshAntigravity()
  expect.soft(second.antigravity?.status).toBe('unavailable')
  expect(usage).toHaveBeenCalledTimes(1)
})

it.each(vaultStates)(
  'keeps the host secondary lane at its original budget with the %s vault',
  async (vault) => {
    onTestFinished(() => {
      vi.restoreAllMocks()
    })
    vi.spyOn(agyGate, 'agyProfileRoutingEnabled').mockReturnValue(false)
    const stat = fs.stat
    vi.spyOn(fs, 'stat').mockImplementation(async (path, options) => {
      if (path !== '/test/vault') {
        return stat(path, options)
      }
      if (vault === 'missing') {
        throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      }
      return stat(import.meta.filename, options)
    })
    const fetch = vi.spyOn(usageFetcher, 'fetchAntigravityRateLimits')
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const { rate, vaultReads, events } = await createDirectHost(fetch)('win32')
    rate.setNetworkProxySettingsResolver(() => ({ httpProxyUrl: 'http://proxy.example.test' }))
    onTestFinished(() => rate.stop())
    using sync = vi.spyOn(rate, 'syncAntigravityAccountsSnapshot')
    rate.setAntigravityFetchTarget(ubuntu)
    await sync.mock.results[0].value
    const before = vaultReads()
    events.length = 0
    for (let n = 0; n < 10; n++) {
      const { reading } = await rate.readAntigravityUsageForTarget(host)
      expect.soft(reading?.usageMetadata?.authProvenance).toBe('host')
    }
    expect.soft(vaultReads() - before).toBe(vault === 'empty' ? 10 : 0)
    expect(events.filter((event) => event === email('alice'))).toEqual([])
  }
)

it.each(['switch', 'recover', 'unverifiable'] as const)(
  'verifies nonempty WSL vault usage after an initial preferred-env failure (%s)',
  async (mode) => {
    const live = mode === 'unverifiable' ? host : ubuntu
    const { service, account, path, controls, usage, vaultWrite, published } = await setupWslUsage(
      'empty',
      live
    )
    vaultWrite.mockImplementation(async (value) => {
      writeFileSync(path, JSON.stringify(value))
    })
    await account.addCurrentAccount()
    await service.syncAntigravityAccountsSnapshot()
    vaultWrite.mockClear()

    let probes = 0
    controls.identityEnvironmentResolved = false
    controls.onIdentity = () => {
      probes += 1
      if (mode !== 'unverifiable' && probes >= 2) {
        controls.identityEnvironmentResolved = true
      }
    }
    if (mode === 'switch') {
      controls.onUsage = () => {
        controls.login = 'bob'
      }
    }

    if (mode === 'unverifiable') {
      const secondary = await service.readAntigravityUsageForTarget(ubuntu)
      expect.soft(secondary).toEqual({
        reading: null,
        accounts: [expect.objectContaining({ email: email('alice'), active: false })],
        switched: true
      })
      service.setAntigravityFetchTarget(ubuntu)
      const liveResult = await service.refreshAntigravity()
      expect.soft(published).toEqual([])
      expect.soft(liveResult.antigravity?.weekly).toBeNull()
      expect(liveResult.antigravityAccounts).toEqual([
        expect.objectContaining({ email: email('alice'), active: false })
      ])
      expect(vaultWrite).not.toHaveBeenCalled()
      return
    }

    const result = await service.refreshAntigravity()
    if (mode === 'switch') {
      expect.soft(published).toEqual([70])
      expect.soft(usage).toHaveBeenCalledTimes(2)
      expect.soft(result.antigravity).toMatchObject({
        weekly: { usedPercent: 70 },
        usageMetadata: { account: { id: null, email: email('bob') } }
      })
      expect(result.antigravityAccounts).toEqual([
        expect.objectContaining({ email: email('alice'), active: false })
      ])
      expect(vaultWrite).not.toHaveBeenCalled()
      return
    }

    expect.soft(published).toEqual([20])
    expect.soft(usage).toHaveBeenCalledTimes(1)
    expect.soft(result.antigravity?.usageMetadata?.account).toEqual({
      id: expect.any(String),
      email: email('alice')
    })
    expect
      .soft(result.antigravityAccounts)
      .toEqual([expect.objectContaining({ email: email('alice'), active: true })])
    expect(vaultWrite).toHaveBeenCalledTimes(1)
  }
)

it('does not republish a removed saved account when unverifiable WSL usage finishes', async () => {
  const { service, account, path, controls, guest, usage, vaultWrite, published } =
    await setupWslUsage('empty')
  vaultWrite.mockImplementation(async (value) => {
    writeFileSync(path, JSON.stringify(value))
  })
  const added = await account.addCurrentAccount()
  const savedId = added.accounts[0]!.id
  controls.login = 'bob'
  await service.syncAntigravityAccountsSnapshot()
  expect(service.cachedAntigravityAccounts()).toEqual([
    expect.objectContaining({ accountId: savedId, email: email('alice'), active: false })
  ])

  controls.identityEnvironmentResolved = false
  let removed = false
  const accountsAfterRemoval: string[][] = []
  service.onStateChange(({ rateLimits }) => {
    if (removed) {
      accountsAfterRemoval.push((rateLimits.antigravityAccounts ?? []).map((a) => a.accountId))
    }
  })

  const baseGuest = guest.getMockImplementation()!
  guest.mockImplementation(async (spec) => {
    const result = await baseGuest(spec)
    if (!removed && spec.args?.includes('usage')) {
      await account.removeAccount(savedId)
      service.deleteAccountReadings('antigravity', savedId)
      await service.syncAntigravityAccountsSnapshot()
      expect(service.cachedAntigravityAccounts()).toEqual([])
      removed = true
    }
    return result
  })

  const result = await service.refreshAntigravity()

  expect.soft(removed).toBe(true)
  expect.soft(accountsAfterRemoval.length).toBeGreaterThan(0)
  expect.soft(accountsAfterRemoval).toEqual(accountsAfterRemoval.map(() => []))
  expect.soft(result.antigravityAccounts).toEqual([])
  expect.soft(result.antigravity?.weekly).toBeNull()
  expect.soft(published).toEqual([])
  expect(usage).toHaveBeenCalledTimes(2)
})
