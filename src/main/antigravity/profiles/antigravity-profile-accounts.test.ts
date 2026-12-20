import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  setSecretStore,
  _resetSecretStoreForTests
} from '../../../shared/secure-storage/secret-store'
import * as gate from '../../../shared/shell/launch/agents/agy-shell-function'
import {
  AntigravityAccountSelectParams,
  AntigravityChatSignInStartParams
} from '../../../shared/rpc-contract/accounts/antigravity-accounts-params'
import * as roots from '../../orca-profiles/profile-storage-paths'
import { credential } from '../native-account-test-fixtures'
import { createEncryptedAntigravityAccountStore } from '../native-account-store'
import { createAntigravityAccountUsageRecorder } from '../../rate-limits/providers/antigravity/antigravity-account-usage'
import { fetchAntigravityRateLimits } from '../../rate-limits/providers/antigravity/antigravity-usage-fetcher'
import { okUsageEnvelope } from '../../rate-limits/providers/antigravity/antigravity-usage-fetcher.test-fixture'
import {
  fetchInactiveAntigravityAccountUsage,
  toInactiveAntigravityRecordInput
} from '../../rate-limits/providers/antigravity/antigravity-inactive-account-usage'
import type { HostAntigravityRunner } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import * as capabilities from './agy-isolation-capability'
import {
  ensureAntigravityProfileDir,
  readAntigravityHostPointer
} from './antigravity-profile-paths'
import { profileAccounts, profileAccountState } from './antigravity-profile-accounts'

let data: string
const target = { runtime: 'host' as const, wslDistro: null }
const limits = {
  provider: 'antigravity' as const,
  status: 'ok' as const,
  session: null,
  weekly: null,
  updatedAt: 1234,
  error: null
}
const result = { stdout: okUsageEnvelope(), stderr: '', code: 0, signal: null, timedOut: false }
beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), 'agy-accounts-'))
  vi.spyOn(roots, 'getProfileUserDataPath').mockReturnValue(data)
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  vi.spyOn(capabilities, 'probeAgyIsolationCapability').mockResolvedValue({
    status: 'supported',
    binaryPath: await realpath(process.execPath),
    version: '1.5.24',
    supportsUnified: false
  })
})
afterEach(async () => {
  vi.restoreAllMocks()
  _resetSecretStoreForTests()
  await rm(data, { recursive: true, force: true })
})

async function signIn(id: string, reauth = false) {
  const store = profileAccounts()
  const flow = await store.login(reauth ? id : undefined)
  const { profileDir, appDataDir } = await ensureAntigravityProfileDir(data, id)
  await writeFile(join(appDataDir, 'antigravity-oauth-token'), credential(id))
  await flow.save(
    {
      id,
      profileDir,
      email: `${id}@example.invalid`,
      subject: id,
      needsReauth: false,
      displayName: flow.account?.displayName
    },
    flow.account
  )
  return profileDir
}

it.skipIf(process.platform === 'win32')(
  'upgrades only ordered metadata and refuses to substitute System Default for a disconnected selection',
  async () => {
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' }),
      encryptString: (value) => Buffer.from(value, 'utf8'),
      decryptString: (bytes) => bytes.toString()
    })
    const file = join(data, 'antigravity-accounts', 'vault')
    await createEncryptedAntigravityAccountStore(file).write({
      selectedAccountId: 'a',
      accountOrder: ['b', 'a'],
      accounts: ['a', 'b'].map((id) => ({
        id,
        email: `${id}@example.invalid`,
        subject: id,
        displayName: id.toUpperCase(),
        authMethod: 'consumer',
        createdAt: 1,
        updatedAt: 2,
        credentials: credential(id)
      }))
    })
    const bytes = await readFile(file)
    const store = profileAccounts()
    const state = profileAccountState(await store.read())
    expect(state.accounts.map((a) => [a.id, a.displayName, a.needsReauth])).toEqual([
      ['b', 'B', true],
      ['a', 'A', true]
    ])
    expect(state.selectedAccountId).toBe('a')
    expect(state.activeAccountId).toBeNull()
    expect(await readAntigravityHostPointer(data)).toMatchObject({ kind: 'invalid' })
    expect(
      await readFile(join(data, 'antigravity-profiles', '.accounts.json'), 'utf8')
    ).not.toMatch(/token|synthetic|credentials|refresh-1/)
    expect(AntigravityChatSignInStartParams.parse({ accountId: 'b' })).toEqual({ accountId: 'b' })
    await signIn('b', true)
    expect((await profileAccounts().read()).selectedAccountId).toBe('a')
    await signIn('a', true)
    expect(await readAntigravityHostPointer(data)).toMatchObject({ accountId: 'a' })
    await store.select(AntigravityAccountSelectParams.parse({ target, accountId: null }).accountId)
    expect(await readAntigravityHostPointer(data)).toEqual({ kind: 'system-default' })
    const after = await readFile(file)
    expect(after.length).toBe(bytes.length)
    expect(after.equals(bytes)).toBe(true)
  }
)

it('preserves unreadable legacy data for recovery', async () => {
  const dir = join(data, 'antigravity-accounts')
  await mkdir(dir)
  await writeFile(join(dir, 'vault'), 'unreadable', { mode: 0o600 })
  await expect(profileAccounts().read()).rejects.toThrow('recovery')
  expect(await readFile(join(dir, 'vault'), 'utf8')).toBe('unreadable')
})

it('reads active and inactive profiles directly and drops results crossing a switch, restart or reauth', async () => {
  const a = await signIn('a')
  const b = await signIn('b')
  const store = profileAccounts()
  await store.select('a')
  const recorder = createAntigravityAccountUsageRecorder()
  const start = await recorder.readSnapshot(target)
  const seen: string[][] = []
  const active = await fetchAntigravityRateLimits({
    resolveEnvironment: async () => ({ HOME: data, AGY_ADC_AUTH: '1', GEMINI_API_KEY: 'secret' }),
    resolveCommand: async () => process.execPath,
    runCommand: async ({ args, env }) => {
      expect(env?.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1')
      expect(env?.AGY_ADC_AUTH).toBeUndefined()
      expect(env?.GEMINI_API_KEY).toBeUndefined()
      seen.push([...(args ?? [])])
      return result
    }
  })
  expect(active.status).toBe('ok')
  expect((await recorder.finish(target, start.login!, active))?.account?.id).toBe('a')
  const candidates = await recorder.readInactiveCandidates!(target)
  const other = candidates.accounts.find((x) => x.id === 'b')!
  const runner: HostAntigravityRunner & { verifiedVersion: string } = {
    program: process.execPath,
    homePath: data,
    env: {},
    platform: 'linux',
    verifiedVersion: '1.5.24',
    verifyVersion: async () => ({ supported: true, version: '1.5.24' }),
    run: async (args, _, options) => {
      expect(options?.env?.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1')
      seen.push([...args])
      return result
    }
  }
  for (const platform of ['darwin', 'win32'] as const) {
    expect(await fetchInactiveAntigravityAccountUsage(other, { ...runner, platform })).toEqual({
      kind: 'skipped'
    })
  }
  const outcome = await fetchInactiveAntigravityAccountUsage(other, runner)
  expect(seen).toEqual(
    [a, b].map((dir) => [
      '--gemini_dir',
      dir,
      '--app_data_dir',
      'antigravity-cli',
      'usage',
      '--output-format',
      'json'
    ])
  )
  expect(await readAntigravityHostPointer(data)).toMatchObject({ accountId: 'a' })
  const input = toInactiveAntigravityRecordInput(other, outcome)!
  expect(input.refreshedCredentials).toBeNull()
  expect(
    (await recorder.recordInactiveReadings!(target, [input]))?.find((x) => x.accountId === 'b')
      ?.rateLimits?.status
  ).toBe('ok')
  expect(
    (await createAntigravityAccountUsageRecorder().finish(target, start.login!, limits))?.switched
  ).toBe(true)
  await store.select('b')
  expect(await readAntigravityHostPointer(data)).toMatchObject({ accountId: 'b' })
  await store.select('a')
  expect((await recorder.finish(target, start.login!, limits))?.switched).toBe(true)
  const stale = await store.login('a')
  await store.select('b')
  await store.select('a')
  await expect(stale.save(stale.account!, stale.account)).rejects.toThrow('changed')
  const next = await recorder.readSnapshot(target)
  await signIn('a', true)
  expect((await recorder.finish(target, next.login!, limits))?.switched).toBe(true)
  await signIn('b', true)
  expect(
    (await recorder.recordInactiveReadings!(target, [input]))?.find((x) => x.accountId === 'b')
      ?.rateLimits
  ).toBeNull()
})

it('blocks a changed identity before launching a background usage command', async () => {
  const dir = await signIn('a')
  await writeFile(join(dir, 'antigravity-cli', 'antigravity-oauth-token'), credential('b'))
  let launched = false
  const reading = await fetchAntigravityRateLimits({
    resolveCommand: async () => process.execPath,
    resolveEnvironment: async () => ({ HOME: data }),
    runCommand: async () => {
      launched = true
      return result
    }
  })
  expect(launched).toBe(false)
  expect(reading.status).not.toBe('ok')
})
