import {
  chmod,
  symlink,
  rename,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  setSecretStore,
  _resetSecretStoreForTests
} from '../../../shared/secure-storage/secret-store'
import {
  AntigravityAccountSelectParams,
  AntigravityChatSignInStartParams
} from '../../../shared/rpc-contract/accounts/antigravity-accounts-params'
import * as roots from '../../orca-profiles/profile-storage-paths'
import { credential } from '../native-account-test-fixtures'
import { createEncryptedAntigravityAccountStore } from '../native-account-store'
import * as durable from '../../filesystem/durable-file-write'
import { runProfileLogin, type ProfileLogin } from './antigravity-profile-login'
import * as capabilities from './agy-isolation-capability'
import {
  ensureAntigravityProfileDir,
  readAntigravityHostPointer
} from './antigravity-profile-paths'
import { profileAccounts, profileAccountState } from './antigravity-profile-accounts'

let data: string
const target = { runtime: 'host' as const, wslDistro: null }
const root = () => join(data, 'antigravity-profiles')
const pointer = () => join(root(), 'selected-host')
const metadata = () => join(root(), '.accounts.json')
const token = (dir: string) => join(dir, 'antigravity-cli', 'antigravity-oauth-token')
beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), 'agy-accounts-'))
  vi.spyOn(roots, 'getProfileUserDataPath').mockReturnValue(data)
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
  await writeFile(join(appDataDir, 'antigravity-oauth-token'), credential(id), { mode: 0o600 })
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
    const directory = join(data, 'antigravity-accounts')
    await chmod(directory, 0)
    try {
      await expect(store.read()).rejects.toThrow('recovery')
      for (const path of [metadata(), pointer()]) {
        await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
      }
    } finally {
      await chmod(directory, 0o700)
    }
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

it.skipIf(process.platform === 'win32')(
  'rejects dangling links to the legacy vault or its parent',
  async () => {
    const parent = join(data, 'antigravity-accounts')
    await symlink(join(data, 'missing'), parent)
    await expect(profileAccounts().read()).rejects.toThrow('recovery')
    await rm(parent)
    await mkdir(parent)
    await symlink(join(data, 'missing'), join(parent, 'vault'))
    await expect(profileAccounts().read()).rejects.toThrow('recovery')
    await expect(readFile(metadata())).rejects.toMatchObject({ code: 'ENOENT' })
  }
)

function complete(flow: ProfileLogin, subject = 'a') {
  return runProfileLogin(
    {
      ...flow,
      verifyIdentity: async () => ({
        issuer: 'https://accounts.google.com',
        email: `${subject}@example.invalid`,
        subject
      })
    },
    { command: 'agy', env: { HOME: data, USERPROFILE: data } },
    new AbortController().signal,
    async (_, __, dir) => {
      await writeFile(token(dir), credential(subject, 2), { mode: 0o600 })
      return null
    },
    () => {}
  )
}

it.skipIf(process.platform === 'win32')(
  'requires the saved grant even with a matching identity and repairs a missing login',
  async () => {
    const dir = await signIn('a')
    const store = profileAccounts()
    await store.select(null)
    await writeFile(token(dir), credential('a', 2))
    await expect(store.select('a')).rejects.toThrow('login changed')
    await rm(token(dir))
    await expect(store.select('a')).rejects.toThrow('private login')
    expect(await readAntigravityHostPointer(data)).toEqual({ kind: 'system-default' })
    const flow = await store.login('a')
    expect(flow.inactive).toBe(true)
    expect(await complete(flow)).toBeNull()
    expect((await store.read()).selectedAccountId).toBeNull()
    expect((await store.select('a')).changed).toBe(true)
  }
)

it('restores the previous pointer on a failed switch and repairs a missing pointer without changing revision', async () => {
  const dir = await signIn('a')
  const store = profileAccounts()
  const before = await store.read()
  const write = durable.writeFileDurable
  vi.spyOn(durable, 'writeFileDurable').mockImplementation(async (...args) => {
    if (args[1] === metadata()) {
      throw new Error('disk full')
    }
    return write(...args)
  })
  await expect(store.select(null)).rejects.toThrow('disk full')
  expect(await readFile(pointer(), 'utf8')).toBe(dir)
  await rm(pointer())
  expect((await store.select('a')).changed).toBe(false)
  expect(await readFile(pointer(), 'utf8')).toBe(dir)
  expect((await store.read()).revision).toBe(before.revision)
})

it.skipIf(process.platform === 'win32')(
  'reports publication failure after a committed login and preserves the new grant',
  async () => {
    const store = profileAccounts()
    const flow = await store.login()
    const write = durable.writeFileDurable
    const spy = vi.spyOn(durable, 'writeFileDurable').mockImplementation(async (...args) => {
      if (args[1] === pointer() && args[2] !== 'sign-in-required') {
        throw new Error('disk full')
      }
      return write(...args)
    })
    await expect(complete(flow)).rejects.toThrow('pointer publication')
    spy.mockRestore()
    const state = await store.read()
    const id = state.selectedAccountId!
    expect(await readFile(pointer(), 'utf8')).toBe('sign-in-required')
    expect(await readFile(token(join(root(), id)), 'utf8')).toBe(credential('a', 2))
    expect((await store.select(id)).changed).toBe(false)
    expect(await readAntigravityHostPointer(data)).toMatchObject({ accountId: id })
  }
)

it.skipIf(process.platform === 'win32').each([true, false])(
  'retains a pending marker on an ambiguous save (reauth %s)',
  async (reauth) => {
    if (reauth) {
      await signIn('a')
    }
    const flow = await profileAccounts().login(reauth ? 'a' : undefined)
    let pending = ''
    const read = flow.read
    flow.read = async (id) => {
      if (pending) {
        throw new Error('offline')
      }
      return read(id)
    }
    flow.save = async (account) => {
      pending = account.id
      throw new Error('interrupted')
    }
    await expect(complete(flow)).rejects.toThrow('interrupted')
    const dir = join(root(), pending)
    expect(JSON.parse(await readFile(join(dir, '.orca-pending-commit.json'), 'utf8'))).toEqual({
      accountId: pending
    })
    expect(await readFile(token(dir), 'utf8')).toBe(credential('a', 2))
  }
)

it('invalidates cached rows on external replacement and rejects a stale sign-in', async () => {
  await signIn('a')
  const store = profileAccounts()
  const stale = await store.login('a')
  const state = JSON.parse(await readFile(metadata(), 'utf8'))
  const next = join(root(), '.replacement')
  await writeFile(
    next,
    JSON.stringify({ ...state, revision: 'external', selectedAccountId: null }),
    { mode: 0o600 }
  )
  await rename(next, metadata())
  expect((await store.read()).selectedAccountId).toBeNull()
  await expect(stale.save(stale.account!, stale.account)).rejects.toThrow('changed')
})
