import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, vi } from 'vitest'
import * as agyGate from '../../../shared/shell/launch/agents/agy-shell-function'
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

export const ubuntu = { runtime: 'wsl', wslDistro: 'Ubuntu' } as const
export const defaultWsl = { ...ubuntu, wslDistro: null }
export const host = { runtime: 'host', wslDistro: null } as const
export const vaultStates = ['empty', 'missing'] as const
type VaultState = (typeof vaultStates)[number]
export const email = (login: string) => `${login}@example.test`

export async function setupWslUsage(
  vault: VaultState,
  liveTarget: typeof ubuntu | typeof host | typeof defaultWsl = ubuntu
) {
  vi.spyOn(agyGate, 'agyProfileRoutingEnabled').mockReturnValue(false)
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
  const resolveDefault = vi
    .spyOn(defaultDistro, 'resolveWslDefaultDistro')
    .mockResolvedValue('Ubuntu')
  const controls = {
    login: 'alice',
    generation: 1,
    running: true,
    signedIn: true,
    version: '1.5.22',
    identityEnvironmentResolved: true,
    usageEnvironmentResolved: true,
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
      return {
        ...result,
        stdout: `present:${Buffer.from(contents).toString('base64')}`,
        environmentResolved: controls.identityEnvironmentResolved
      }
    }
    if (spec.script) {
      return { ...result, code: controls.signedIn ? 0 : 1 }
    }
    if (spec.args?.[0] === '--version') {
      return { ...result, code: controls.version ? 0 : 127, stdout: controls.version }
    }
    expect(spec.args).toContain('usage')
    return { ...result, stdout: usage(), environmentResolved: controls.usageEnvironmentResolved }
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
  const sync = vi.spyOn(service, 'syncAntigravityAccountsSnapshot')
  service.setAntigravityAccountUsageRecorder(createAntigravityAccountUsageRecorder())
  await sync.mock.results[0]?.value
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
    account,
    dir,
    path,
    controls,
    fetch,
    resolveDefault,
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
