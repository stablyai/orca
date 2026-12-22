import { readFile, writeFile, chmod, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import * as secrets from '../../../shared/secure-storage/secret-store'
import * as gate from '../../../shared/shell/launch/agents/agy-shell-function'
import * as durable from '../../filesystem/durable-file-write'
import * as roots from '../../orca-profiles/profile-storage-paths'
import { createOrcadSecretStore } from '../../orcad/credentials/orcad-secret-store'
import { credential } from '../native-account-test-fixtures'
import { pinnedProfile, selectedAgyProfile } from './agy-profile-launch'
import { profileBackups, removeProfile } from './agy-profile-service'
import { profileAccounts, profileAccountState } from './antigravity-profile-accounts'
import { legacyStore, vaultFile } from './antigravity-profile-upgrade'

const unix = it.skipIf(process.platform === 'win32')
const row = (id: string, generation: number) => ({
  id,
  subject: id,
  email: `${id}@example.invalid`,
  authMethod: 'consumer' as const,
  createdAt: 1,
  updatedAt: generation,
  credentials: credential(id, generation)
})
const first = row('a', 1)
let data: string
const save = (...others: ReturnType<typeof row>[]) =>
  legacyStore(data).write({ selectedAccountId: 'a', accounts: [first, ...others] })
beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), 'agy-upgrade-'))
  onTestFinished(async () => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    secrets._resetSecretStoreForTests()
    await rm(data, { recursive: true, force: true })
  })
  vi.stubEnv('HOME', join(data, 'home'))
  vi.stubEnv('USERPROFILE', join(data, 'home'))
  vi.spyOn(roots, 'getProfileUserDataPath').mockReturnValue(data)
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  const key = createOrcadSecretStore()
  await key.prepare({
    keyDir: data,
    platform: 'linux',
    env: {},
    legacyKeyring: null,
    machineIdentity: () => '0123456789abcdef0123456789abcdef',
    isTemporaryKeyDir: () => false
  })
  secrets.setSecretStore(key)
  await save(row('b', 2))
})

unix('compares pending backups without publishing any login', async () => {
  const store = profileAccounts()
  const before = await store.read()
  const snapshot = await profileBackups(new Set(), 1_700_000_000_000)
  expect(snapshot?.backups.map((b) => b.account.id)).toEqual(['b'])
  expect(await store.load()).toEqual(before)
  for (const id of ['a', 'b']) {
    await expect(stat(join(store.root, id))).rejects.toMatchObject({ code: 'ENOENT' })
  }
})

async function interruptPromotion() {
  const store = profileAccounts()
  await store.read()
  const write = durable.writeFileDurable
  const fail = vi.spyOn(durable, 'writeFileDurable').mockImplementation(async (...args) => {
    if (args[1] === join(store.root, '.accounts.json')) {
      throw new Error('disk full')
    }
    return write(...args)
  })
  await expect(store.fill('b')).rejects.toThrow('disk full')
  fail.mockRestore()
  expect((await stat(join(store.root, 'b'))).isDirectory()).toBe(true)
  return store
}

unix('allows sign-in after an interrupted promotion and damage to the original store', async () => {
  const store = await interruptPromotion()
  await writeFile(vaultFile(data), 'damaged')
  expect((await store.login('b')).account?.needsReauth).toBe(true)
  await expect(stat(join(store.root, 'b'))).rejects.toMatchObject({ code: 'ENOENT' })
})

unix('discards an interrupted promotion when the old account was deleted', async () => {
  const store = await interruptPromotion()
  await save()
  expect((await store.read()).byId.has('b')).toBe(false)
  await expect(stat(join(store.root, 'b'))).rejects.toMatchObject({ code: 'ENOENT' })
})

unix('keeps a removal when the old store cannot be written and retries later', async () => {
  const store = profileAccounts()
  await store.read()
  await store.fill('a')
  const dir = join(data, 'antigravity-accounts')
  await chmod(dir, 0o500)
  try {
    expect((await removeProfile('b')).byId.has('b')).toBe(false)
    expect((await store.read()).selectedAccountId).toBe('a')
    expect((await legacyStore(data).read()).accounts).toHaveLength(2)
  } finally {
    await chmod(dir, 0o700)
  }
  await store.read(true)
  expect((await legacyStore(data).read()).accounts.map((a) => a.id)).toEqual(['a'])
})

unix('refreshes only pending accounts and keeps a local rename through sign-in', async () => {
  const store = profileAccounts()
  await store.read()
  await store.fill('a')
  const named = { ...row('b', 2), displayName: 'Personal' }
  await save(named)
  expect((await store.read()).byId.get('b')?.displayName).toBe('Personal')
  const renamed = { ...named, displayName: 'New' }
  await save(renamed)
  expect((await store.read()).byId.get('b')?.displayName).toBe('New')
  await store.edit((s) => ({
    accounts: s.accounts.map((a) => (a.id === 'b' ? { ...a, displayName: 'Work' } : a))
  }))
  await save(row('b', 3))
  expect((await store.login('b')).account).toMatchObject({
    displayName: 'Work',
    updatedAt: 3,
    needsReauth: false
  })
  expect((await store.load())?.byId.get('b')?.pending).toBeUndefined()
})

unix('keeps an explicit System default choice when the unreadable list returns', async () => {
  const store = profileAccounts()
  const file = join(data, 'antigravity-accounts', 'vault')
  const bytes = await readFile(file)
  await writeFile(file, 'damaged')
  await expect(store.read()).rejects.toThrow('Choose System default')
  const { state } = await store.select(null)
  expect(state.vaultVersion).toBeUndefined()
  expect(state.accounts).toEqual([])
  await writeFile(file, bytes)
  const restored = await store.read()
  expect(restored.accounts.map((a) => a.id)).toEqual(['a', 'b'])
  expect(restored.selectedAccountId).toBeNull()
})

unix(
  'retries a locked store once per launch and remembers the failure between launches',
  async () => {
    const store = profileAccounts()
    await store.read()
    await store.fill('b')
    await save(row('b', 3))
    let checks = 0
    const key = secrets.getSecretStore()
    secrets.setSecretStore({ ...key, isEncryptionAvailable: () => (++checks, false) })
    await expect(selectedAgyProfile(data)).rejects.toThrow('Unlock')
    await store.read()
    expect(checks).toBe(1)
    const home = join(data, 'home')
    expect(await pinnedProfile(data, 'b', home)).toBe(join(store.root, 'b'))
    expect(checks).toBe(2)
    secrets.setSecretStore(key)
    expect((await selectedAgyProfile(data))?.accountId).toBe('a')
  }
)

unix('explains the missing accounts until the original store can be read', async () => {
  const store = profileAccounts()
  const key = secrets.getSecretStore()
  const locked = { ...key, isEncryptionAvailable: () => false }
  secrets.setSecretStore(locked)
  await store.select(null)
  expect(profileAccountState(await store.read()).listError).toContain('Unlock')
  secrets.setSecretStore(key)
  expect(profileAccountState(await store.read(true)).listError).toBeUndefined()
  await store.fill('a')
  await save(row('b', 3))
  secrets.setSecretStore(locked)
  expect(profileAccountState(await store.read()).listError).toContain('Unlock')
  secrets.setSecretStore(key)
  await store.read(true)
  await store.fill('b')
  secrets.setSecretStore(locked)
  await removeProfile('b')
  const remaining = profileAccountState(await store.read())
  expect(remaining.accounts.map((a) => a.id)).toEqual(['a'])
  expect(remaining.listError).toBeUndefined()
})

unix('keeps legacy refusals with the login until verified usage succeeds', async () => {
  const { selectedAgySignIn } = await import('./agy-launch-selection')
  const { detectAntigravityChatAuth } = await import('../antigravity-chat-auth-detect')
  const { profileUsage } =
    await import('../../rate-limits/providers/antigravity/antigravity-profile-usage')
  const { output } =
    await import('../../rate-limits/providers/antigravity/antigravity-profile-usage.test-fixture')
  const capability = await import('./agy-isolation-capability')
  const { realpath } = await import('node:fs/promises')
  vi.spyOn(capability, 'probeAgyIsolationCapability').mockResolvedValue({
    status: 'supported',
    binaryPath: await realpath(process.execPath),
    version: '1.5.22',
    supportsUnified: false
  })
  const store = profileAccounts()
  const home = join(data, 'home')
  const write = (signedOutAt?: number) =>
    legacyStore(data).write({
      selectedAccountId: 'a',
      accounts: [{ ...first, signedOutAt }, row('b', 2)]
    })
  await write(10)
  expect(await selectedAgySignIn(home)).toBe('signedOut')
  const detected = await detectAntigravityChatAuth({
    config: () => null,
    launchEnv: async () => ({ HOME: home }),
    apiKeyStatus: async () => ({ saved: false, inEnvironment: false })
  })
  expect(detected.googleSignIn.personal).toBe(false)
  expect(detected.agySignedOut).toBe(true)
  await write()
  expect(await selectedAgySignIn(home)).toBe('signedIn')
  await write(12)
  expect(await selectedAgySignIn(home)).toBe('signedOut')
  await store.fill('a')
  expect(await store.signedOut()).toEqual([['a', 1, 12]])
  expect(await readFile(join(store.root, '.accounts.json'), 'utf8')).not.toContain('signedOutAt')
  const backups = async () =>
    (await profileBackups(new Set(), 1_700_000_000_000))?.backups.map((b) => b.account.id)
  await store.select('b')
  expect(await backups()).toEqual([])
  await store.select('a')
  const runner = {
    homePath: home,
    program: process.execPath,
    env: {},
    platform: process.platform,
    run: async () => output(),
    verifyVersion: async () => ({ supported: true as const, version: '1.5.22' })
  }
  expect(await profileUsage(runner)).toMatchObject({ code: 0 })
  expect(await store.signedOut()).toEqual([])
  expect(await selectedAgySignIn(home)).toBe('signedIn')
  await store.select('b')
  expect(await backups()).toEqual(['a'])
})
