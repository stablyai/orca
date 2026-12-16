import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as secrets from '../../../shared/secure-storage/secret-store'
import * as windowsFiles from '../../../shared/secure-storage/windows-credential-file-io'
import * as accountHost from '../../antigravity/native-account-host'
import { AntigravityAccountService } from '../../antigravity/native-account-service'
import { createEncryptedAntigravityAccountStore } from '../../antigravity/native-account-store'
import { createAntigravityWslCredentialBackend } from '../../antigravity/native-wsl-credentials'
import * as distroGate from '../../wsl/discovery/wsl-background-distro-gate'
import * as defaultDistro from '../../wsl/discovery/wsl-default-distro'
import * as wsl from '../../wsl/execution/wsl-runner'
import * as credentialGate from '../providers/antigravity/antigravity-usage-credential-gate'
import { createAntigravityAccountUsageRecorder } from '../providers/antigravity/antigravity-account-usage'
import * as usageFetcher from '../providers/antigravity/antigravity-usage-fetcher'
import { okUsageEnvelope } from '../providers/antigravity/antigravity-usage-fetcher.test-fixture'
import { credential } from '../../antigravity/native-account-test-fixtures'
import { RateLimitService } from './rate-limit-service'

vi.mock('node:fs/promises', async (importOriginal) => ({ ...(await importOriginal<typeof fs>()) }))
vi.mock('./service-window-lifecycle', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readPersistedCredentialFlags: async () => ({})
}))

const ubuntu = { runtime: 'wsl', wslDistro: 'Ubuntu' } as const
const defaultWsl = { ...ubuntu, wslDistro: null }
const host = { runtime: 'host', wslDistro: null } as const
const vaultStates = ['empty', 'missing'] as const
type VaultState = (typeof vaultStates)[number]
const email = (login: string) => `${login}@example.test`

async function setup(
  vault: VaultState,
  liveTarget: typeof ubuntu | typeof host | typeof defaultWsl = ubuntu
) {
  const service = new RateLimitService()
  const dir = mkdtempSync(join(tmpdir(), 'orca-agy-wsl-usage-'))
  onTestFinished(() => {
    service.stop()
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
  })
  const path = join(dir, 'vault')
  if (vault === 'empty') {
    writeFileSync(path, '{"accounts":[],"selectedAccountId":null}')
  }
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const stat = vi.spyOn(fs, 'stat')
  vi.spyOn(windowsFiles, 'readPrivateWindowsCredentialFile').mockImplementation((file) =>
    fs.readFile(file)
  )
  const decrypt = vi.fn((contents: Buffer) => contents.toString())
  vi.spyOn(secrets, 'getSecretStore').mockReturnValue({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' }),
    encryptString: (contents) => Buffer.from(contents),
    decryptString: decrypt
  })
  vi.spyOn(defaultDistro, 'resolveWslDefaultDistro').mockResolvedValue('Ubuntu')
  const controls = {
    login: 'alice',
    generation: 1,
    running: true,
    signedIn: true,
    version: '1.5.22',
    onUsage: () => {},
    onIdentity: () => {}
  }
  const identity = vi.fn((_distro: string | undefined, login: string) => {
    const contents = credential(login, controls.generation, email(login))
    controls.onIdentity()
    return contents
  })
  const usage = vi.fn(() => {
    const remaining = controls.login === 'alice' ? 0.8 : 0.3
    controls.onUsage()
    return okUsageEnvelope(remaining)
  })
  const guest = vi.spyOn(wsl, 'runWslProcess').mockImplementation(async (spec) => {
    const result = { code: 0, stdout: '', stderr: '', timedOut: false, environmentResolved: true }
    if (spec.script?.includes("printf 'present:%s")) {
      const contents = identity(spec.distro, controls.login)
      return { ...result, stdout: `present:${Buffer.from(contents).toString('base64')}` }
    }
    if (spec.script) {
      return { ...result, code: controls.signedIn ? 0 : 1 }
    }
    if (spec.args?.[0] === '--version') {
      return { ...result, code: controls.version ? 0 : 127, stdout: controls.version }
    }
    expect(spec.args).toContain('usage')
    return { ...result, stdout: usage() }
  })
  const hostCredentials = vi.spyOn(credentialGate, 'checkHostAntigravityUsageCredentials')
  const fetch = vi.spyOn(usageFetcher, 'fetchAntigravityRateLimits')
  vi.spyOn(distroGate, 'isWslDistroRunningForBackgroundWork').mockImplementation(
    async () => controls.running
  )
  const store = createEncryptedAntigravityAccountStore(path)
  const vaultRead = vi.spyOn(store, 'read')
  const vaultWrite = vi.spyOn(store, 'write')
  const account = new AntigravityAccountService(
    store,
    createAntigravityWslCredentialBackend('Ubuntu', {
      runningState: async () => (controls.running ? 'running' : 'stopped'),
      run: guest
    })
  )
  vi.spyOn(accountHost, 'getAntigravityAccountVaultPath').mockImplementation((distro) =>
    distro ? path : join(path, 'host')
  )
  vi.spyOn(accountHost, 'getAntigravityAccountService').mockResolvedValue(account)
  service.setAntigravityFetchTarget(liveTarget)
  service.setAntigravityAccountUsageRecorder(createAntigravityAccountUsageRecorder())
  await service.syncAntigravityAccountsSnapshot()
  expect(guest).not.toHaveBeenCalled()
  for (const operation of [stat, vaultRead, decrypt]) {
    operation.mockClear()
  }
  const published: number[] = []
  service.onStateChange(({ rateLimits }) => {
    const reading = rateLimits.antigravity
    if (reading?.status === 'ok' && reading.weekly) {
      published.push(reading.weekly.usedPercent)
    }
  })
  return {
    service,
    controls,
    fetch,
    stat,
    decrypt,
    guest,
    identity,
    usage,
    hostCredentials,
    vaultRead,
    vaultWrite,
    published
  }
}

it.each(vaultStates)('retries a switched WSL login with the %s vault', async (vault) => {
  const fixture = await setup(vault)
  fixture.controls.onUsage = () => {
    fixture.controls.login = 'bob'
  }
  const { antigravity } = await fixture.service.refreshAntigravity()
  expect.soft(fixture.published).toEqual([70])
  expect.soft(fixture.usage).toHaveBeenCalledTimes(2)
  expect(antigravity).toMatchObject({
    weekly: { usedPercent: 70 },
    usageMetadata: { account: { id: null, email: email('bob') } }
  })
  const samples = fixture.identity.mock.calls.map(([, login]) => login)
  expect(samples).toEqual(['alice', 'bob', 'bob', 'bob'])
  expect(fixture.vaultWrite).not.toHaveBeenCalled()
})

it('drops the retry if the WSL login switches again', async () => {
  const { service, controls, identity, usage, published } = await setup('empty')
  controls.onUsage = () => {
    controls.login = controls.login === 'alice' ? 'bob' : 'alice'
  }
  await service.refreshAntigravity()
  expect(published).toEqual([])
  expect(usage).toHaveBeenCalledTimes(2)
  expect(identity).toHaveBeenCalledTimes(4)
})

it('stamps a default-distro reading after a same-subject token refresh', async () => {
  const { service, controls, identity, usage } = await setup('empty', defaultWsl)
  controls.onUsage = () => {
    controls.generation++
  }
  const { antigravity } = await service.refreshAntigravity()
  expect(antigravity).toMatchObject({
    weekly: { usedPercent: 20 },
    usageMetadata: { authProvenance: 'wsl:ubuntu:email:alice@example.test' }
  })
  expect(identity.mock.calls.map(([distro]) => distro)).toEqual(['Ubuntu', 'Ubuntu'])
  expect(usage).toHaveBeenCalledTimes(1)
})

it('cancels when the default distro changes before usage', async () => {
  const { service, fetch, guest, identity } = await setup('empty', defaultWsl)
  vi.mocked(defaultDistro.resolveWslDefaultDistro)
    .mockResolvedValueOnce('Ubuntu')
    .mockResolvedValueOnce('Debian')
  await service.refreshAntigravity()
  expect(await fetch.mock.results[0]?.value).toMatchObject({
    error: 'Antigravity usage refresh was cancelled.'
  })
  expect(guest).toHaveBeenCalledTimes(2)
  expect(identity).not.toHaveBeenCalled()
})

it.each(['stop', 'supersede'])('cancels while sampling the login on %s', async (action) => {
  const { service, controls, fetch, usage, identity } = await setup('empty')
  controls.onIdentity = () => {
    if (action === 'stop') {
      service.stop()
    } else {
      service.setAntigravityFetchTarget(host)
    }
  }
  await service.refreshAntigravity()
  const result = await fetch.mock.results[0]?.value
  expect(result?.error).toBe('Antigravity usage refresh was cancelled.')
  expect(identity).toHaveBeenCalledTimes(1)
  expect(usage).not.toHaveBeenCalled()
})

it.each(vaultStates)('drops a switch in secondary WSL with the %s vault', async (vault) => {
  const { service, controls, identity, usage } = await setup(vault, host)
  controls.onUsage = () => {
    controls.login = 'bob'
  }
  expect(await service.readAntigravityUsageForTarget(ubuntu)).toEqual({
    reading: null,
    accounts: [],
    switched: true
  })
  expect(identity.mock.calls.map(([, login]) => login)).toEqual(['alice', 'bob'])
  expect(usage).toHaveBeenCalledTimes(1)
})

const scenarios = [
  ['disabled', 'empty', 0, 0, 0],
  ['stopped', 'missing', 0, 0, 0],
  ['stopped', 'empty', 0, 1, 1],
  ['signed-out', 'empty', 1, 1, 1],
  ['agy-missing', 'empty', 2, 1, 1],
  ['agy-unsupported', 'empty', 2, 1, 1],
  ['active', 'empty', 5, 2, 2]
] as const

it.each(scenarios)(
  'bounds WSL operations for %s with the %s vault at 1 and 10 polls',
  async (name, vault, guestPerPoll, readsPerPoll, decryptsPerPoll) => {
    const fixture = await setup(vault)
    const { service, controls } = fixture
    if (name === 'disabled') {
      service.setProviderUsagePolicyResolver(() => 'disabled')
    }
    controls.running = name !== 'stopped'
    controls.signedIn = name !== 'signed-out'
    controls.version =
      name === 'agy-missing' ? '' : name === 'agy-unsupported' ? '1.0.0' : controls.version
    for (let n = 1; n <= 10; n++) {
      await service.refreshAntigravity({ allowDisabled: false })
      if (n !== 1 && n !== 10) {
        continue
      }
      expect(fixture.stat).toHaveBeenCalledTimes(name === 'disabled' ? 0 : (1 + readsPerPoll) * n)
      expect(fixture.vaultRead).toHaveBeenCalledTimes(readsPerPoll * n)
      expect(fixture.decrypt).toHaveBeenCalledTimes(decryptsPerPoll * n)
      expect(fixture.guest).toHaveBeenCalledTimes(guestPerPoll * n)
      expect(fixture.identity).toHaveBeenCalledTimes(name === 'active' ? 2 * n : 0)
      expect(fixture.usage).toHaveBeenCalledTimes(name === 'active' ? n : 0)
      expect(fixture.hostCredentials).not.toHaveBeenCalled()
      expect(fixture.vaultWrite).not.toHaveBeenCalled()
    }
  }
)
