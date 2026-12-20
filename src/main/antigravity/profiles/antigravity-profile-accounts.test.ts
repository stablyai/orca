import * as fs from 'node:fs/promises'
import * as credentials from './antigravity-profile-credential'
import { lock } from '../../../shared/filesystem/file-lock'
import { privateDirectoryLock } from '../../../shared/filesystem/private-directory-lock'
import * as paths from './antigravity-profile-paths'
import { selectedAgyProfile, resolveAgyProfileLaunch } from './agy-profile-launch'
import { withCredentialLock, withProfileLock } from './antigravity-profile-lock'
import { AGY_HOST_SELECTION } from '../agy-account-selection'
const { lstat, mkdir, readFile, rename, utimes, writeFile } = fs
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
import { profileAccounts, profileAccountState } from './antigravity-profile-accounts'

const unix = it.skipIf(process.platform === 'win32')
let data: string
const target = { runtime: 'host' as const, wslDistro: null }
const root = () => join(data, 'antigravity-profiles')
const privateGuard =
  (check = async () => {}) =>
  (path: string) =>
    privateDirectoryLock(path, check)
const pointer = () => join(root(), 'selected-host')
const metadata = () => join(root(), '.accounts.json')
const token = (dir: string) => join(dir, 'antigravity-cli', 'antigravity-oauth-token')
beforeEach(async () => {
  data = await fs.mkdtemp(join(tmpdir(), 'agy-accounts-'))
  vi.spyOn(roots, 'getProfileUserDataPath').mockReturnValue(data)
  vi.spyOn(capabilities, 'probeAgyIsolationCapability').mockResolvedValue({
    status: 'supported',
    binaryPath: await fs.realpath(process.execPath),
    version: '1.5.24',
    supportsUnified: false
  })
})
afterEach(async () => {
  vi.restoreAllMocks()
  _resetSecretStoreForTests()
  await fs.rm(data, { recursive: true, force: true })
})

async function signIn(id: string, reauth = false) {
  const store = profileAccounts()
  const flow = await store.login(reauth ? id : undefined)
  const { profileDir, appDataDir } = await paths.ensureAntigravityProfileDir(data, id)
  await writeFile(join(appDataDir, 'antigravity-oauth-token'), credential(id), { mode: 0o600 })
  const account = {
    id,
    profileDir,
    email: `${id}@example.invalid`,
    subject: id,
    needsReauth: false
  }
  await flow.save({ ...account, displayName: flow.account?.displayName }, flow.account)
  return profileDir
}

unix('upgrades ordered metadata without substituting System Default', async () => {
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
  await fs.chmod(directory, 0)
  try {
    await expect(store.read()).rejects.toThrow('recovery')
    for (const path of [metadata(), pointer()]) {
      await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  } finally {
    await fs.chmod(directory, 0o700)
  }
  const state = profileAccountState(await store.read())
  expect(state.accounts.map((a) => [a.id, a.displayName, a.needsReauth])).toEqual([
    ['b', 'B', true],
    ['a', 'A', true]
  ])
  expect(state.selectedAccountId).toBe('a')
  expect(state.activeAccountId).toBeNull()
  expect(await paths.readAntigravityHostPointer(data)).toMatchObject({ kind: 'invalid' })
  expect(await readFile(metadata(), 'utf8')).not.toMatch(/token|synthetic|credentials|refresh-1/)
  expect(AntigravityChatSignInStartParams.parse({ accountId: 'b' })).toEqual({ accountId: 'b' })
  await signIn('b', true)
  expect((await profileAccounts().read()).selectedAccountId).toBe('a')
  await signIn('a', true)
  expect(await paths.readAntigravityHostPointer(data)).toMatchObject({ accountId: 'a' })
  await store.select(AntigravityAccountSelectParams.parse({ target, accountId: null }).accountId)
  expect(await paths.readAntigravityHostPointer(data)).toEqual({ kind: 'system-default' })
  const after = await readFile(file)
  expect(after.length).toBe(bytes.length)
  expect(after.equals(bytes)).toBe(true)
})

it('preserves unreadable legacy data for recovery', async () => {
  const dir = join(data, 'antigravity-accounts')
  await mkdir(dir)
  await writeFile(join(dir, 'vault'), 'unreadable', { mode: 0o600 })
  await expect(profileAccounts().read()).rejects.toThrow('recovery')
  expect(await readFile(join(dir, 'vault'), 'utf8')).toBe('unreadable')
})

unix('rejects dangling links to the legacy vault or its parent', async () => {
  const parent = join(data, 'antigravity-accounts')
  await fs.symlink(join(data, 'missing'), parent)
  await expect(profileAccounts().read()).rejects.toThrow('recovery')
  await fs.rm(parent)
  await mkdir(parent)
  await fs.symlink(join(data, 'missing'), join(parent, 'vault'))
  await expect(profileAccounts().read()).rejects.toThrow('recovery')
  await expect(readFile(metadata())).rejects.toMatchObject({ code: 'ENOENT' })
})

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

unix('requires saved grant with matching identity and repairs missing login', async () => {
  const dir = await signIn('a')
  const store = profileAccounts()
  await store.select(null)
  await writeFile(token(dir), credential('a', 2))
  await expect(store.select('a')).rejects.toThrow('login changed')
  await fs.rm(token(dir))
  await expect(store.select('a')).rejects.toThrow('private login')
  expect(await paths.readAntigravityHostPointer(data)).toEqual({ kind: 'system-default' })
  const flow = await store.login('a')
  expect(flow.inactive).toBe(true)
  expect(await complete(flow)).toBeNull()
  expect((await store.read()).selectedAccountId).toBeNull()
  expect((await store.select('a')).changed).toBe(true)
})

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
  await fs.rm(pointer())
  expect((await store.select('a')).changed).toBe(false)
  expect(await readFile(pointer(), 'utf8')).toBe(dir)
  expect((await store.read()).revision).toBe(before.revision)
})

unix('reports publication failure after committed login and keeps new grant', async () => {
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
  expect(await paths.readAntigravityHostPointer(data)).toMatchObject({ accountId: id })
})

unix.each([true, false])('retains pending marker on ambiguous save (%s)', async (reauth) => {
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
  expect(JSON.parse(await readFile(paths.pendingPath(dir), 'utf8'))).toMatchObject({
    accountId: pending,
    mode: reauth ? 'reauth' : 'add',
    stagedGrantDigest: expect.stringMatching(/^[a-f0-9]{64}$/)
  })
  expect(await readFile(token(dir), 'utf8')).toBe(credential('a', 2))
  await expect(resolveAgyProfileLaunch(data, `id:${pending}`, [], { HOME: data })).rejects.toThrow(
    'Pending'
  )
  if (reauth) {
    await expect(selectedAgyProfile(data)).rejects.toThrow('Pending')
    await expect(profileAccounts().select('a')).rejects.toThrow('Pending')
    await complete(await profileAccounts().login('a'))
    expect((await selectedAgyProfile(data))?.accountId).toBe('a')
  }
})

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

unix('clears the pending marker after in-place rollback', async () => {
  const dir = await signIn('a')
  const flow = await profileAccounts().login('a')
  flow.save = async () => {
    throw new Error('interrupted')
  }
  await expect(complete(flow)).rejects.toThrow('interrupted')
  expect(await readFile(token(dir), 'utf8')).toBe(credential('a'))
  expect((await selectedAgyProfile(data))?.accountId).toBe('a')
})

it('recovers a committed switch after pointer readback fails and keeps repeats silent', async () => {
  const b = await signIn('b')
  await signIn('a')
  const store = profileAccounts()
  const read = paths.readPrivate
  const failure = vi.spyOn(paths, 'readPrivate').mockImplementation(async (...args) => {
    const contents = await read(...args)
    if (args[0] === pointer() && contents === b) {
      throw new Error('readback')
    }
    return contents
  })
  await expect(store.select('b')).rejects.toThrow('pointer publication')
  expect(AGY_HOST_SELECTION.current()).toBe('a')
  failure.mockRestore()
  const writes = vi.spyOn(durable, 'writeFileDurable')
  expect((await store.select('b')).changed).toBe(false)
  expect(AGY_HOST_SELECTION.current()).toBe('b')
  expect(AGY_HOST_SELECTION.target()).toBe('b')
  const revision = AGY_HOST_SELECTION.selectionRevision()
  expect((await store.select('b')).changed).toBe(false)
  expect(AGY_HOST_SELECTION.selectionRevision()).toBe(revision)
  expect(writes).not.toHaveBeenCalled()
})

unix('rejects a swapped root before opening the accounts lock', async () => {
  const decoy = join(data, 'decoy')
  await mkdir(decoy, { mode: 0o700 })
  const create = paths.privateDirectory
  vi.spyOn(paths, 'privateDirectory').mockImplementationOnce(async (...args) => {
    await create(...args)
    await rename(root(), join(data, 'old'))
    await fs.symlink(decoy, root())
  })
  await expect(profileAccounts().read()).rejects.toThrow()
  expect(await fs.readdir(decoy)).toEqual([])
})

unix.each([true, false])('leaves replacement lock untouched on release (%s)', async (cred) => {
  const dir = await signIn('a')
  const decoy = join(data, 'decoy')
  await mkdir(decoy, { mode: 0o700 })
  const sentinel = join(decoy, cred ? '.credential.lock' : '.accounts.lock')
  await writeFile(sentinel, 'safe')
  const swap = async () => {
    const victim = cred ? dir : root()
    await rename(victim, join(data, 'old'))
    await fs.symlink(decoy, victim)
  }
  await expect(
    cred ? withCredentialLock(dir, swap) : withProfileLock(root(), join(root(), '.accounts'), swap)
  ).rejects.toThrow()
  expect(await readFile(sentinel, 'utf8')).toBe('safe')
})

unix.each([false, true])(
  'recovers failed staged reads for live generation (%s)',
  async (changed) => {
    const dir = await signIn('a')
    const flow = await profileAccounts().login('a')
    const read = credentials.profileCredential
    const spy = vi.spyOn(credentials, 'profileCredential').mockImplementation(async (path) => {
      const staged = await read(path)
      if (path !== dir) {
        staged.assertCurrent = async () => {
          await lstat(paths.pendingPath(dir))
          if (changed) {
            await writeFile(token(dir), credential('a', 2))
          }
          throw new Error('staged read failed')
        }
      }
      return staged
    })
    await expect(complete(flow)).rejects.toThrow(changed ? 'login changed' : 'staged read failed')
    spy.mockRestore()
    if (changed) {
      await expect(selectedAgyProfile(data)).rejects.toThrow('Pending')
      await expect(profileAccounts().select('a')).rejects.toThrow('Pending')
    } else {
      await expect(lstat(paths.pendingPath(dir))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await readFile(token(dir), 'utf8')).toBe(credential('a'))
      expect((await selectedAgyProfile(data))?.accountId).toBe('a')
      expect((await profileAccounts().select('a')).changed).toBe(false)
    }
  }
)

unix('rejects lock links during release and stale recovery', async () => {
  const dir = await signIn('a')
  const file = join(dir, '.credential.lock')
  const decoy = join(data, 'decoy')
  await writeFile(decoy, 'safe')
  await utimes(decoy, 1, 1)
  const before = await lstat(decoy)
  await expect(
    withCredentialLock(dir, async () => {
      await rename(file, join(dir, 'old'))
      await fs.symlink(decoy, file)
    })
  ).rejects.toThrow('Unsafe private lock')
  await expect(withCredentialLock(dir, async () => {})).rejects.toThrow('Unsafe private lock')
  expect((await lstat(file)).isSymbolicLink()).toBe(true)
  expect((await lstat(decoy)).mtimeMs).toBe(before.mtimeMs)
  expect(await readFile(decoy, 'utf8')).toBe('safe')
})

it('publishes guards atomically across stale delays and recovers truncated guards', async () => {
  const file = join(data, 'private')
  const [leaf, guard] = [`${file}.lock`, `${file}.lock.reclaim`]
  const acquire = (retries?: { retries: number; minTimeout: number; maxTimeout: number }) =>
    lock(file, { guard: privateGuard(), ...(retries ? { retries } : {}) })
  const deadToken = '12345678-1234-4123-8123-1234567890ab'
  const dead = () =>
    writeFile(leaf, JSON.stringify({ pid: 2147483647, createdAt: 1, token: deadToken })).then(() =>
      utimes(leaf, 1, 1)
    )
  const now = Date.now
  let offset = 0
  vi.spyOn(Date, 'now').mockImplementation(() => now() + offset)
  await dead()
  const [hitLink, goLink] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const realLink = fs.link
  const linkSpy = vi.spyOn(fs, 'link').mockImplementation(async (src, dst) => {
    if (dst === guard) {
      linkSpy.mockRestore()
      hitLink.resolve()
      await goLink.promise
    }
    return realLink(src, dst)
  })
  const delayedA = acquire()
  await hitLink.promise
  await expect(lstat(guard)).rejects.toMatchObject({ code: 'ENOENT' })
  offset = 15_000
  const releaseB = await acquire()
  goLink.resolve()
  await expect(delayedA).rejects.toMatchObject({ code: 'ELOCKED' })
  await expect(acquire()).rejects.toMatchObject({ code: 'ELOCKED' })
  await releaseB()
  await dead()
  const [hitUnlink, goUnlink] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const realUnlink = fs.unlink
  const unlinkSpy = vi.spyOn(fs, 'unlink').mockImplementation(async (target) => {
    if (target === leaf) {
      unlinkSpy.mockRestore()
      hitUnlink.resolve()
      await goUnlink.promise
    }
    return realUnlink(target)
  })
  const winner = acquire()
  await hitUnlink.promise
  expect(JSON.parse(await readFile(guard, 'utf8')).pid).toBe(process.pid)
  const guardIno = (await lstat(guard)).ino
  await utimes(guard, 1, 1)
  offset = 30_000
  await expect(acquire()).rejects.toMatchObject({ code: 'ELOCKED' })
  expect((await lstat(guard)).ino).toBe(guardIno)
  goUnlink.resolve()
  const finish = await winner
  await expect(acquire()).rejects.toMatchObject({ code: 'ELOCKED' })
  await finish()
  offset = 0
  await dead()
  await fs.link(leaf, `${leaf}.tmp-${deadToken}`)
  await writeFile(guard, '{"pid":')
  await expect(acquire()).rejects.toMatchObject({ code: 'ELOCKED' })
  expect(await readFile(guard, 'utf8')).toBe('{"pid":')
  await utimes(guard, 1, 1)
  await acquire({ retries: 1, minTimeout: 1, maxTimeout: 1 }).then((release) => release())
  expect(await fs.readdir(data)).toEqual([])
})

it('rejects pre-link temp replacement and cleans up transient stat EIO', async () => {
  const dir = join(data, 'tmp-checks')
  await mkdir(dir)
  const other = join(dir, 'other')
  await writeFile(other, 'keep')
  let checks = 0
  await expect(
    lock(join(dir, 'p'), {
      guard: privateGuard(async () => {
        if (++checks === 2) {
          const tmp = (await fs.readdir(dir)).find((n) => n.includes('.tmp-'))!
          await fs.unlink(join(dir, tmp))
          await fs.link(other, join(dir, tmp))
        }
      })
    })
  ).rejects.toThrow('Unsafe private lock')
  await expect(lstat(join(dir, 'p.lock'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await lstat(other)).nlink).toBe(2)
  const statDir = join(data, 'stat-eio')
  await mkdir(statDir)
  const sample = await fs.open(other, 'r')
  const proto: typeof sample = Object.getPrototypeOf(sample)
  await sample.close()
  vi.spyOn(proto, 'stat').mockRejectedValueOnce(Object.assign(new Error('eio'), { code: 'EIO' }))
  await expect(lock(join(statDir, 'p'), { guard: privateGuard() })).rejects.toMatchObject({
    code: 'EIO'
  })
  expect(await fs.readdir(statDir)).toEqual([])
})

it.each([false, true])('retires only its lock after heartbeat EIO (%s)', async (replace) => {
  const file = join(data, 'private.lock')
  const sample = await fs.open(file, 'w')
  const prototype: typeof sample = Object.getPrototypeOf(sample)
  await sample.close()
  await fs.unlink(file)
  vi.spyOn(prototype, 'utimes').mockRejectedValueOnce(
    Object.assign(new Error('heartbeat failed'), { code: 'EIO' })
  )
  const lost = Promise.withResolvers<Error>()
  const options = { guard: privateGuard(), lockfilePath: file, update: 1000 }
  const release = await lock(file, { ...options, onCompromised: lost.resolve })
  await expect(lost.promise).resolves.toMatchObject({ code: 'ECOMPROMISED' })
  if (replace) {
    await rename(file, `${file}.old`)
    await writeFile(file, 'replacement')
  }
  await release()
  if (replace) {
    expect(await readFile(file, 'utf8')).toBe('replacement')
  } else {
    await lock(file, options).then((unlock) => unlock())
  }
})
