import { createOrcadSecretStore } from '../../orcad/credentials/orcad-secret-store'
import { profileBackups, removeProfile } from './agy-profile-service'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { lock } from '../../../shared/filesystem/file-lock'
import * as openDir from '../../../shared/open-directory'
import { privateDirectoryLock } from '../../../shared/filesystem/private-directory-lock'
import * as gate from '../../../shared/shell/launch/agents/agy-shell-function'
import * as rpcParams from '../../../shared/rpc-contract/accounts/antigravity-accounts-params'
import * as secrets from '../../../shared/secure-storage/secret-store'
import * as acpLaunch from '../../acp/launch/acp-launch-command'
import * as durable from '../../filesystem/durable-file-write'
import * as roots from '../../orca-profiles/profile-storage-paths'
import * as launchSupport from '../../runtime/agent-session/launch/structured-agent-launch-support'
import type { RpcContext } from '../../runtime/rpc/core'
import { ANTIGRAVITY_ACCOUNT_METHODS } from '../../runtime/rpc/methods/accounts/antigravity-accounts'
import * as chatBackend from '../../runtime/rpc/methods/accounts/antigravity-chat-backend'
import * as chatRoute from '../antigravity-chat-route'
import { AGY_HOST_SELECTION as sel } from '../agy-account-selection'
import { createEncryptedAntigravityAccountStore } from '../native-account-store'
import { credential } from '../native-account-test-fixtures'
import * as capabilities from './agy-isolation-capability'
import { AgyUnsupportedVersionError } from './agy-isolation-errors'
import { resolveAgyProfileLaunch, selectedAgyProfile } from './agy-profile-launch'
import { profileAccounts, profileAccountState } from './antigravity-profile-accounts'
import * as credentials from './antigravity-profile-credential'
import { withCredentialLock, withProfileLock } from './antigravity-profile-lock'
import { runProfileLogin, type ProfileLogin } from './antigravity-profile-login'
import * as paths from './antigravity-profile-paths'

const { lstat, mkdir, readFile, rename, utimes, writeFile } = fs
vi.mock('node:fs/promises', async (orig) => ({ ...(await orig<typeof fs>()) }))
const unix = it.skipIf(process.platform === 'win32')
let data: string
const target = { runtime: 'host' as const, wslDistro: null }
const root = () => join(data, 'antigravity-profiles')
const pointer = () => join(root(), 'selected-host')
const metadata = () => join(root(), '.accounts.json')
const token = (d: string) => join(d, 'antigravity-cli', 'antigravity-oauth-token')
const text = (p: string) => readFile(p, 'utf8')
const ownerJson = (pid: number, id: string) => JSON.stringify({ pid, createdAt: 1, token: id })
const legacyDir = () => join(data, 'antigravity-accounts')
function guardFn(check = async () => {}) {
  return (p: string) => privateDirectoryLock(p, check)
}
const codeErr = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code })
const msgErr = (p: Promise<unknown>, msg: string) => expect(p).rejects.toThrow(msg)
const assertPending = () =>
  Promise.all(
    [selectedAgyProfile(data), profileAccounts().select('a')].map((p) => msgErr(p, 'Pending'))
  )
const eio = () => Object.assign(new Error('eio'), { code: 'EIO' })
const decoyDir = () => mkdir(join(data, 'decoy'), { mode: 0o700 }).then(() => join(data, 'decoy'))
const swap = async (v: string, d: string) => (await rename(v, join(data, 'old')), fs.symlink(d, v))
const handleProto = (p: string, flag: 'r' | 'w') =>
  fs.open(p, flag).then((s) => s.close().then((): typeof s => Object.getPrototypeOf(s)))
const failDurable = (match: (...a: Parameters<typeof durable.writeFileDurable>) => boolean) => {
  const write = durable.writeFileDurable
  return vi
    .spyOn(durable, 'writeFileDurable')
    .mockImplementation((...a) =>
      match(...a) ? Promise.reject(new Error('disk full')) : write(...a)
    )
}
function pauseFs(key: 'link' | 'unlink', match: (...args: unknown[]) => boolean) {
  const [hit, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const [realL, realU] = [fs.link, fs.unlink]
  const step = async (...args: unknown[]) => {
    if (match(...args)) {
      spy.mockRestore()
      hit.resolve()
      await go.promise
    }
  }
  const spy =
    key === 'link'
      ? vi.spyOn(fs, 'link').mockImplementation(async (...a) => (await step(...a), realL(...a)))
      : vi.spyOn(fs, 'unlink').mockImplementation(async (...a) => (await step(...a), realU(...a)))
  return { hit: hit.promise, go: () => go.resolve() }
}
async function signIn(id: string, reauth = false) {
  const flow = await profileAccounts().login(reauth ? id : undefined)
  const { profileDir, appDataDir } = await paths.ensureAntigravityProfileDir(data, id)
  await writeFile(join(appDataDir, 'antigravity-oauth-token'), credential(id), { mode: 0o600 })
  const acct = { id, profileDir, email: `${id}@example.invalid`, subject: id, needsReauth: false }
  await flow.save({ ...acct, displayName: flow.account?.displayName }, flow.account)
  return profileDir
}
const complete = (flow: ProfileLogin, subject = 'a') => {
  const write = (_: string, __: Record<string, string>, dir: string) =>
    writeFile(token(dir), credential(subject, 2), { mode: 0o600 }).then(() => null)
  const launch = { command: 'agy', env: { HOME: data, USERPROFILE: data } }
  const sig = new AbortController().signal
  return runProfileLogin(flow, launch, sig, write, () => {})
}
beforeEach(async () => {
  data = await fs.mkdtemp(join(tmpdir(), 'agy-accounts-'))
  vi.stubEnv('HOME', data)
  vi.stubEnv('USERPROFILE', data)
  vi.spyOn(roots, 'getProfileUserDataPath').mockReturnValue(data)
  const binaryPath = await fs.realpath(process.execPath)
  vi.spyOn(capabilities, 'probeAgyIsolationCapability').mockResolvedValue({
    status: 'supported',
    binaryPath,
    version: '1.5.24',
    supportsUnified: false
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  secrets._resetSecretStoreForTests()
  return fs.rm(data, { recursive: true, force: true })
})
unix('upgrades ordered metadata without substituting System Default', async () => {
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  const home = join(data, 'home')
  vi.stubEnv('HOME', home)
  const linked = join(home, 'dotfiles')
  await mkdir(join(linked, 'antigravity-cli'), { recursive: true })
  await fs.symlink(linked, join(home, '.gemini'))
  await writeFile(join(home, 'rules'), 'rules')
  await fs.symlink(join(home, 'rules'), join(linked, 'GEMINI.md'))
  const tools = join(linked, 'antigravity-cli', 'mcp_oauth_tokens.json')
  await writeFile(tools, '{}')
  const storeKey = createOrcadSecretStore()
  await storeKey.prepare({
    keyDir: data,
    platform: 'linux',
    env: {},
    legacyKeyring: null,
    machineIdentity: () => '0123456789abcdef0123456789abcdef',
    isTemporaryKeyDir: () => false
  })
  secrets.setSecretStore(storeKey)
  const [dir, file] = [legacyDir(), join(legacyDir(), 'vault')]
  const mk = (id: string) => ({
    id,
    email: `${id}@example.invalid`,
    subject: id,
    displayName: id.toUpperCase(),
    authMethod: 'consumer' as const,
    createdAt: 1,
    updatedAt: 2,
    credentials: credential(id)
  })
  const unified = {
    ...mk('b'),
    credentials: JSON.stringify({ ...JSON.parse(credential('b')), unified: true })
  }
  const duplicate = { ...mk('a'), id: 'c', displayName: 'Work' }
  const vault = {
    selectedAccountId: 'a',
    accountOrder: ['b', 'c', 'a'],
    accounts: [mk('a'), unified, duplicate]
  }
  await createEncryptedAntigravityAccountStore(file).write(vault)
  const [bytes, store] = [await readFile(file), profileAccounts()]
  await fs.chmod(dir, 0)
  try {
    await msgErr(store.read(), 'could not be read')
    await Promise.all([metadata(), pointer()].map((p) => codeErr(lstat(p), 'ENOENT')))
  } finally {
    await fs.chmod(dir, 0o700)
  }
  let attempts = 0
  secrets.setSecretStore({ ...storeKey, isEncryptionAvailable: () => (++attempts, false) })
  await msgErr(store.read(), 'Unlock')
  await msgErr(store.read(), 'Unlock')
  expect(attempts).toBe(1)
  secrets.setSecretStore(storeKey)
  await writeFile(pointer(), 'sign-in-required', { mode: 0o600 })
  const interrupted = failDurable((_, p) => p === metadata())
  await msgErr(store.read(true), 'disk full')
  interrupted.mockRestore()
  await codeErr(lstat(join(root(), 'a')), 'ENOENT')
  const state = profileAccountState(await store.read())
  await codeErr(lstat(join(root(), 'a')), 'ENOENT')
  expect((await profileBackups(new Set(), Date.now()))?.backups.map((b) => b.account.id)).toEqual([
    'b'
  ])
  await codeErr(lstat(join(root(), 'a')), 'ENOENT')
  await store.fill('a')
  expect(await text(join(root(), 'a', 'GEMINI.md'))).toBe('rules')
  expect(await fs.realpath(join(root(), 'a', 'antigravity-cli', 'mcp_oauth_tokens.json'))).toBe(
    await fs.realpath(tools)
  )
  await codeErr(lstat(join(root(), 'b')), 'ENOENT')
  await store.fill('b')
  expect(await text(token(join(root(), 'a')))).toBe(credential('a'))
  expect(await text(`${token(join(root(), 'b'))}-unified`)).toBe(unified.credentials)
  const rows = state.accounts.map((a) => [a.id, a.displayName, a.needsReauth])
  expect(rows).toEqual([
    ['b', 'B', false],
    ['c', 'Work', false],
    ['a', 'A', false]
  ])
  expect([state.selectedAccountId, state.activeAccountId, state.profileAccounts]).toEqual([
    'a',
    'a',
    true
  ])
  expect(await paths.readAntigravityHostPointer(data)).toMatchObject({ kind: 'managed' })
  expect(await text(metadata())).not.toMatch(/token|synthetic|credentials|refresh-1/)
  expect(rpcParams.AntigravityChatSignInStartParams.parse({ accountId: 'b' }).accountId).toBe('b')
  await signIn('b', true)
  expect((await profileAccounts().read()).selectedAccountId).toBe('a')
  await signIn('a', true)
  expect(await paths.readAntigravityHostPointer(data)).toMatchObject({ accountId: 'a' })
  const selArg = rpcParams.AntigravityAccountSelectParams.parse({ target, accountId: null })
  await store.select(selArg.accountId)
  expect(await paths.readAntigravityHostPointer(data)).toEqual({ kind: 'system-default' })
  await store.select('a')
  const snapshot = await text(metadata())
  const managed = await text(pointer())
  await fs.unlink(metadata())
  await msgErr(store.read(), 'recovery')
  await codeErr(lstat(metadata()), 'ENOENT')
  expect(await text(pointer())).toBe(managed)
  expect((await readFile(file)).equals(bytes)).toBe(true)
  await writeFile(metadata(), snapshot, { mode: 0o600 })
  secrets.setSecretStore({ ...storeKey, isEncryptionAvailable: () => false })
  await removeProfile('c')
  secrets.setSecretStore(storeKey)
  const legacy = createEncryptedAntigravityAccountStore(file)
  await legacy.write({ ...vault, accounts: [...vault.accounts, mk('d')] })
  expect((await store.read()).accounts.map((a) => a.id)).toEqual(['b', 'a', 'd'])
  const cut = failDurable((_, p) => p === metadata())
  await msgErr(store.fill('d'), 'disk full')
  cut.mockRestore()
  await legacy.write(vault)
  expect((await store.read()).byId.has('d')).toBe(false)
  await codeErr(lstat(join(root(), 'd')), 'ENOENT')
  await legacy.write({ ...vault, accounts: [...vault.accounts, mk('d')] })
  await store.read()
  await fs.chmod(dir, 0o500)
  try {
    expect((await removeProfile('d')).byId.has('d')).toBe(false)
    expect((await store.read()).selectedAccountId).toBe('a')
  } finally {
    await fs.chmod(dir, 0o700)
  }
  await store.read(true)
  expect((await legacy.read()).accounts.map((a) => a.id)).toEqual(['a', 'b'])
})
it('preserves unreadable legacy data and rejects dangling vault links', async () => {
  secrets.setSecretStore({
    isEncryptionAvailable: () => true,
    describeSealing: () => ({ kind: 'os-keychain' }),
    describeProtectionGap: () => null,
    encryptString: () => Buffer.alloc(0),
    decryptString: () => {
      throw new Error('invalid ciphertext')
    }
  })
  const [dir, file] = [legacyDir(), join(legacyDir(), 'vault')]
  await mkdir(dir).then(() => writeFile(file, 'unreadable', { mode: 0o600 }))
  await msgErr(profileAccounts().read(), 'Choose System default')
  expect(await text(file)).toBe('unreadable')
  if (process.platform !== 'win32') {
    await fs.rm(dir, { recursive: true }).then(() => fs.symlink(join(data, 'missing'), dir))
    await msgErr(profileAccounts().read(), 'Choose System default')
    await fs.rm(dir).then(() => mkdir(dir))
    await fs.symlink(join(data, 'missing'), file)
    await msgErr(profileAccounts().read(), 'Choose System default')
    await codeErr(lstat(metadata()), 'ENOENT')
  }
})
unix('accepts renewal for the same identity and repairs missing login', async () => {
  const [dir, store] = [await signIn('a'), profileAccounts()]
  await store.select(null).then(() => writeFile(token(dir), credential('a', 2)))
  const grant = (await store.read()).byId.get('a')?.grant
  await store.select('a')
  expect((await store.read()).byId.get('a')?.grant).not.toEqual(grant)
  await store.select(null)
  await writeFile(token(dir), credential('b', 3))
  await msgErr(store.select('a'), 'login changed')
  await fs.rm(token(dir)).then(() => msgErr(store.select('a'), 'private login'))
  expect(await paths.readAntigravityHostPointer(data)).toEqual({ kind: 'system-default' })
  const flow = await store.login('a')
  expect([flow.inactive, await complete(flow)]).toEqual([true, null])
  const after = [(await store.read()).selectedAccountId, (await store.select('a')).changed]
  expect(after).toEqual([null, true])
})
it('restores the previous pointer on a failed switch and repairs a missing pointer without changing revision', async () => {
  const [dir, store] = [await signIn('a'), profileAccounts()]
  const before = await store.read()
  failDurable((_, p) => p === metadata())
  await msgErr(store.select(null), 'disk full')
  expect(await text(pointer())).toBe(dir)
  await fs.rm(pointer())
  expect((await store.select('a')).changed).toBe(false)
  expect([await text(pointer()), (await store.read()).revision]).toEqual([dir, before.revision])
})
unix('reports publication failure after committed login and keeps new grant', async () => {
  const [store, flow] = [profileAccounts(), await profileAccounts().login()]
  const spy = failDurable((_, p, body) => p === pointer() && body !== 'sign-in-required')
  await msgErr(complete(flow), 'pointer publication')
  spy.mockRestore()
  const id = (await store.read()).selectedAccountId!
  const out = [await text(pointer()), await text(token(join(root(), id)))]
  expect(out).toEqual(['sign-in-required', credential('a', 2)])
  expect((await store.select(id)).changed).toBe(false)
  expect(await paths.readAntigravityHostPointer(data)).toMatchObject({ accountId: id })
})
unix.each([true, false])('retains pending marker on ambiguous save (%s)', async (reauth) => {
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  await (reauth && signIn('a'))
  const flow = await profileAccounts().login(reauth ? 'a' : undefined)
  let [pending, read] = ['', flow.read]
  flow.read = (id) => (pending ? Promise.reject(new Error('offline')) : read(id))
  flow.save = (a) => ((pending = a.id), Promise.reject(new Error('interrupted')))
  await msgErr(complete(flow), 'interrupted')
  const dir = join(root(), pending)
  expect(JSON.parse(await text(paths.pendingPath(dir)))).toMatchObject({
    accountId: pending,
    mode: reauth ? 'reauth' : 'add',
    stagedGrantDigest: expect.stringMatching(/^[a-f0-9]{64}$/)
  })
  expect(await text(token(dir))).toBe(credential('a', 2))
  await msgErr(
    resolveAgyProfileLaunch(data, `id:${pending}`, [], { HOME: data }),
    reauth ? 'Pending' : 'Antigravity profile is unavailable.'
  )
  await msgErr(paths.assertCommitted(dir), 'Pending')
  if (reauth) {
    await assertPending()
    await complete(await profileAccounts().login('a'))
    expect((await selectedAgyProfile(data))?.accountId).toBe('a')
  }
})
it('invalidates cached rows on external replacement and rejects a stale sign-in', async () => {
  await signIn('a')
  const [store, next] = [profileAccounts(), join(root(), '.replacement')]
  const [stale, prev] = [await store.login('a'), JSON.parse(await text(metadata()))]
  const put = (v: unknown) =>
    writeFile(next, JSON.stringify(v), { mode: 0o600 }).then(() => rename(next, metadata()))
  await put({ ...prev, revision: 'external', selectedAccountId: null })
  expect((await store.read()).selectedAccountId).toBeNull()
  await msgErr(stale.save(stale.account!, stale.account), 'changed')
  await put({ revision: 'x', accounts: [], selectedAccountId: '' })
  await msgErr(store.read(), 'selectedAccountId')
})
unix('clears the pending marker after in-place rollback', async () => {
  const [dir, flow] = [await signIn('a'), await profileAccounts().login('a')]
  flow.save = () => Promise.reject(new Error('interrupted'))
  await msgErr(complete(flow), 'interrupted')
  const cur = [await text(token(dir)), (await selectedAgyProfile(data))?.accountId]
  expect(cur).toEqual([credential('a'), 'a'])
})
it('recovers a committed switch after pointer readback fails and keeps repeats silent', async () => {
  const [b, store, read] = [await signIn('b'), profileAccounts(), paths.readPrivate]
  await signIn('a')
  const fail = vi
    .spyOn(paths, 'readPrivate')
    .mockImplementation((...a) =>
      read(...a).then((c) =>
        a[0] === pointer() && c === b ? Promise.reject(new Error('readback')) : c
      )
    )
  await msgErr(store.select('b'), 'pointer publication')
  expect(sel.current()).toBe('b')
  fail.mockRestore()
  const writes = vi.spyOn(durable, 'writeFileDurable')
  expect((await store.select('b')).changed).toBe(false)
  expect([sel.current(), sel.target()]).toEqual(['b', 'b'])
  const [rev, r] = [sel.selectionRevision(), await store.select('b')]
  expect([r.changed, sel.selectionRevision(), writes.mock.calls.length]).toEqual([false, rev, 0])
})
unix('rejects a swapped root before opening the accounts lock', async () => {
  const [decoy, create] = [await decoyDir(), paths.privateDirectory]
  vi.spyOn(paths, 'privateDirectory').mockImplementationOnce(
    async (...a) => (await create(...a), swap(root(), decoy))
  )
  await expect(profileAccounts().read()).rejects.toThrow()
  expect(await fs.readdir(decoy)).toEqual([])
})
unix.each([true, false])('leaves replacement lock untouched on release (%s)', async (cred) => {
  const [dir, decoy] = [await signIn('a'), await decoyDir()]
  const sentinel = join(decoy, cred ? '.credential.lock' : '.accounts.lock')
  await writeFile(sentinel, 'safe')
  const doSwap = () => swap(cred ? dir : root(), decoy)
  const op = cred
    ? withCredentialLock(dir, doSwap)
    : withProfileLock(root(), join(root(), '.accounts'), doSwap)
  await expect(op).rejects.toThrow()
  expect(await text(sentinel)).toBe('safe')
})
unix.each([false, true])(
  'recovers failed staged reads for live generation (%s)',
  async (changed) => {
    const [dir, read] = [await signIn('a'), credentials.profileCredential]
    const flow = await profileAccounts().login('a')
    const spy = vi.spyOn(credentials, 'profileCredential').mockImplementation(async (p) => {
      const staged = await read(p)
      if (p !== dir) {
        staged.assertCurrent = async () => {
          await lstat(paths.pendingPath(dir))
          await (changed && writeFile(token(dir), credential('a', 2)))
          throw new Error('staged read failed')
        }
      }
      return staged
    })
    await msgErr(complete(flow), changed ? 'login changed' : 'staged read failed')
    spy.mockRestore()
    if (changed) {
      await assertPending()
    } else {
      await codeErr(lstat(paths.pendingPath(dir)), 'ENOENT')
      const cur = [await text(token(dir)), (await selectedAgyProfile(data))?.accountId]
      const res = [...cur, (await profileAccounts().select('a')).changed]
      expect(res).toEqual([credential('a'), 'a', false])
    }
  }
)
unix('rejects lock links during release and stale recovery', async () => {
  const [dir, decoy] = [await signIn('a'), join(data, 'decoy')]
  const file = join(dir, '.credential.lock')
  await writeFile(decoy, 'safe').then(() => utimes(decoy, 1, 1))
  const before = await lstat(decoy)
  const unsafe = (fn: () => Promise<unknown>) =>
    msgErr(withCredentialLock(dir, fn), 'Unsafe private lock')
  await unsafe(() => swap(file, decoy))
  await unsafe(async () => {})
  const info = [(await lstat(file)).isSymbolicLink(), (await lstat(decoy)).mtimeMs]
  expect([...info, await text(decoy)]).toEqual([true, before.mtimeMs, 'safe'])
})
it('publishes guards atomically across stale delays and recovers truncated guards', async () => {
  const [file, deadId] = [join(data, 'private'), '12345678-1234-4123-8123-1234567890ab']
  const now = Date.now
  const [leaf, guard] = [`${file}.lock`, `${file}.lock.reclaim`]
  const acquire = (retries?: { retries: number; minTimeout: number; maxTimeout: number }) =>
    lock(file, { guard: guardFn(), ...(retries ? { retries } : {}) })
  const dead = () => writeFile(leaf, ownerJson(2147483647, deadId)).then(() => utimes(leaf, 1, 1))
  let offset = 0
  vi.spyOn(Date, 'now').mockImplementation(() => now() + offset)
  await dead()
  const [onLink, delayedA] = [pauseFs('link', (_, d) => d === guard), acquire()]
  await onLink.hit
  await codeErr(lstat(guard), 'ENOENT')
  offset = 15_000
  const releaseB = await acquire()
  onLink.go()
  await Promise.all([codeErr(delayedA, 'ELOCKED'), codeErr(acquire(), 'ELOCKED')])
  await releaseB().then(dead)
  const [onUnlink, winner] = [pauseFs('unlink', (p) => p === leaf), acquire()]
  await onUnlink.hit
  const [guardPid, guardIno] = [JSON.parse(await text(guard)).pid, (await lstat(guard)).ino]
  expect(guardPid).toBe(process.pid)
  await utimes(guard, 1, 1)
  offset = 30_000
  await codeErr(acquire(), 'ELOCKED')
  expect((await lstat(guard)).ino).toBe(guardIno)
  onUnlink.go()
  const finish = await winner
  await codeErr(acquire(), 'ELOCKED')
  await finish()
  offset = 0
  await dead().then(() =>
    Promise.all([fs.link(leaf, `${leaf}.tmp-${deadId}`), writeFile(guard, '{"pid":')])
  )
  await codeErr(acquire(), 'ELOCKED')
  expect(await text(guard)).toBe('{"pid":')
  await utimes(guard, 1, 1)
  await acquire({ retries: 1, minTimeout: 1, maxTimeout: 1 }).then((r) => r())
  expect(await fs.readdir(data)).toEqual([])
})
it('rejects pre-link temp replacement and cleans up transient stat EIO', async () => {
  const [dir, statDir] = [join(data, 'tmp-checks'), join(data, 'stat-eio')]
  await Promise.all([mkdir(dir), mkdir(statDir)])
  const other = join(dir, 'other')
  await writeFile(other, 'keep')
  let checks = 0
  const replace = async () => {
    if (++checks === 2) {
      const tmp = (await fs.readdir(dir)).find((n) => n.includes('.tmp-'))!
      await fs.unlink(join(dir, tmp)).then(() => fs.link(other, join(dir, tmp)))
    }
  }
  await msgErr(lock(join(dir, 'p'), { guard: guardFn(replace) }), 'Unsafe private lock')
  await codeErr(lstat(join(dir, 'p.lock')), 'ENOENT')
  expect((await lstat(other)).nlink).toBe(2)
  vi.spyOn(await handleProto(other, 'r'), 'stat').mockRejectedValueOnce(eio())
  await codeErr(lock(join(statDir, 'p'), { guard: guardFn() }), 'EIO')
  expect(await fs.readdir(statDir)).toEqual([])
})
it.each([false, true])('retires only its lock after heartbeat EIO (%s)', async (replace) => {
  const file = join(data, 'private.lock')
  vi.spyOn(await handleProto(file, 'w'), 'utimes').mockRejectedValueOnce(eio())
  await fs.unlink(file)
  const lost = Promise.withResolvers<Error>()
  const opts = { guard: guardFn(), lockfilePath: file, update: 1000 }
  const release = await lock(file, { ...opts, onCompromised: lost.resolve })
  await expect(lost.promise).resolves.toMatchObject({ code: 'ECOMPROMISED' })
  await (replace && rename(file, `${file}.old`).then(() => writeFile(file, 'replacement')))
  await release()
  await (replace
    ? expect(text(file)).resolves.toBe('replacement')
    : lock(file, opts).then((u) => u()))
})
it('skips chat backend discovery on reduced macOS usage-menu profile list', async () => {
  await signIn('a')
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  const spy = vi
    .spyOn(chatBackend, 'withAntigravityChatBackend')
    .mockImplementation(async (_, __, s) => s)
  const [list, orig] = [ANTIGRAVITY_ACCOUNT_METHODS[0], process.platform]
  const setOs = (v: string) =>
    Object.defineProperty(process, 'platform', { configurable: true, value: v })
  setOs('darwin')
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat backend is mocked so runtime is not dereferenced.
    const ctx: RpcContext = { clientId: 'desktop-renderer', runtime: {} as RpcContext['runtime'] }
    await list.handler({ runtime: 'host', usageMenu: true }, ctx)
    expect(spy).toHaveBeenCalledTimes(0)
    await list.handler({ runtime: 'host' }, ctx)
    expect(spy).toHaveBeenCalledTimes(1)
  } finally {
    setOs(orig)
  }
})
it('skips host pointer rewrite on inactive reauth, repairs bad UTF-8, checks selected dir, and skips default lock repeats', async () => {
  const [bDir, aDir, store] = [await signIn('b'), await signIn('a'), profileAccounts()]
  const writes = vi.spyOn(durable, 'writeFileDurable')
  const ptrCount = () => writes.mock.calls.filter((c) => c[1] === pointer()).length
  const rev = sel.selectionRevision()
  await signIn('b', true)
  expect([ptrCount(), sel.selectionRevision()]).toEqual([0, rev])
  await writeFile(pointer(), Buffer.from([0xff]), { mode: 0o600 }).then(() => writes.mockClear())
  await signIn('b', true)
  expect([ptrCount(), await text(pointer())]).toEqual([1, aDir])
  await fs.rm(aDir, { recursive: true, force: true })
  await msgErr(signIn('b', true), 'pointer publication')
  if (process.platform !== 'win32') {
    await fs.symlink(bDir, aDir)
    await msgErr(signIn('b', true), 'pointer publication')
    await fs.unlink(aDir)
  }
  await store.select(null)
  const idSpy = vi.spyOn(paths, 'profileDirectoryIdentity')
  writes.mockClear()
  const res = await store.select(null)
  expect([res.changed, writes.mock.calls.length, idSpy.mock.calls.length]).toEqual([false, 0, 0])
})
it('sweeps aged abandoned temps across lock names while preserving live, mismatched, and unsafe entries', async () => {
  const dir = await mkdir(join(data, 'sweep')).then(() => join(data, 'sweep'))
  const [other, dead, pid] = [join(dir, 'other'), 2147483647, process.pid]
  const tmp = (id: string, base = 'p') => `${base}.lock.tmp-${id}`
  const [d1, d2, d3, d4, lv, l2, mm, fr, lk, sy] = [...Array(10)].map(randomUUID)
  const seed = (n: string, b: string, at = dir) =>
    writeFile(join(at, n), b).then(() => utimes(join(at, n), 1, 1))
  await Promise.all([
    seed('leg.lock', ownerJson(pid, 'legacy-owner')),
    seed(tmp(d1), ownerJson(dead, d1)),
    seed(tmp(d2), ''),
    seed(tmp(d3), `{"pid":1,"createdAt":1,"token":"${d3.slice(0, 8)}`),
    seed(tmp(d4, randomUUID()), ownerJson(dead, d4)),
    seed(tmp(lv), ownerJson(pid, lv)),
    seed(tmp(l2), ownerJson(pid, 'legacy-owner')),
    seed(tmp(mm), ownerJson(dead, randomUUID())),
    writeFile(join(dir, tmp(fr)), ownerJson(dead, fr)),
    seed('other', 'keep')
  ])
  await fs.link(other, join(dir, tmp(lk)))
  const keep = ['leg.lock', 'other', ...[lv, l2, mm, fr, lk].map((k) => tmp(k))]
  if (process.platform !== 'win32') {
    await fs.symlink(other, join(dir, tmp(sy))).then(() => keep.push(tmp(sy)))
  }
  await codeErr(lock(join(dir, 'leg'), { guard: guardFn() }), 'ELOCKED')
  const run = (name = 'p', at = dir) => lock(join(at, name), { guard: guardFn() }).then((u) => u())
  await run()
  expect((await fs.readdir(dir)).sort()).toEqual(keep.sort())
  const neg = await mkdir(join(data, 'neg')).then(() => join(data, 'neg'))
  const bad = ['not-a-lock', '{"pid":this is a note', '{"pid":01', '{"pid":1,"createdAt":00']
  const negs = [
    ...bad.map((b) => [tmp(randomUUID()), b]),
    [tmp(randomUUID()), '{"pid":1,"createdAt":1,"token":"legacy-owner"} trailing'],
    [tmp('abcdef12-3456-4789-abcd-0123456789ab'), '{"pid":1,"createdAt":1,"token":"ABCDEF'],
    [tmp('ABCDEF12-3456-4789-ABCD-0123456789AB'), '{'],
    ['short.lock.tmp-deadbeef', '{']
  ]
  await Promise.all(negs.map(([n, b]) => seed(n, b, neg))).then(() => run('p', neg))
  expect((await fs.readdir(neg)).sort()).toEqual(negs.map(([n]) => n).sort())
  await run()
  const [late, x] = [randomUUID(), tmp(randomUUID(), 'x').slice(0, 8)]
  await seed(tmp(late, x), ownerJson(dead, late)).then(() => run(randomUUID()))
  expect(await fs.readdir(dir)).toContain(tmp(late, x))
  for (let i = 0; i < 8; i++) {
    await run(randomUUID())
  }
  expect((await fs.readdir(dir)).sort()).toEqual(keep.sort())
  let [opens, closes] = [0, 0]
  const realOpen = openDir.openDirectory
  vi.spyOn(openDir, 'openDirectory').mockImplementation(async (...a) => {
    const h = await realOpen(...a)
    const close = h.close.bind(h)
    return (opens++, Object.assign(h, { close: async () => (await close(), closes++) }))
  })
  const mkDir = (n: string, k = 0) =>
    mkdir(join(data, n), { mode: 0o700 }).then(() =>
      Promise.all([...Array(k)].map((_, j) => writeFile(join(data, n, `f${j}`), '')))
    )
  const burst = [...Array(24)].map((_, i) => `b${i}`)
  await Promise.all(burst.map((n) => mkDir(n, 15)))
  await Promise.all(burst.map((n) => withCredentialLock(join(data, n), async () => {})))
  expect([opens >= 16, opens - closes <= 16]).toEqual([true, true])
  for (let i = 0; i < 20; i++) {
    await mkDir(`e${i}`).then(() => withCredentialLock(join(data, `e${i}`), async () => {}))
  }
  expect(opens - closes).toBe(0)
})

it('refuses managed select on downgraded agy without mutating selection while keeping System default allowed', async () => {
  await signIn('a')
  const bDir = await signIn('b')
  const store = profileAccounts()
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  vi.spyOn(chatBackend, 'withAntigravityChatBackend').mockImplementation(async (_, __, s) => s)
  vi.mocked(capabilities.probeAgyIsolationCapability).mockResolvedValue({
    status: 'unsupported-version',
    version: '1.5.14'
  })

  await expect(store.select('a')).rejects.toThrow(
    'Update agy to 1.5.16+ to switch accounts (found 1.5.14).'
  )
  expect((await store.read()).selectedAccountId).toBe('b')
  expect(await text(pointer())).toBe(bDir)

  const rpcRuntime = (s: ReturnType<typeof getDefaultSettings>): RpcContext['runtime'] => {
    const partial = { requireStore: () => ({ getSettings: () => s }) }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test RPC handlers only dereference requireStore().getSettings().
    return partial as unknown as RpcContext['runtime']
  }
  const selectMethod = ANTIGRAVITY_ACCOUNT_METHODS.find(
    (m) => m.name === 'accounts.antigravitySelect'
  )!
  const settings = {
    ...getDefaultSettings(data),
    agentCmdOverrides: { antigravity: process.execPath }
  }
  const ctx: RpcContext = { clientId: 'desktop-renderer', runtime: rpcRuntime(settings) }
  await expect(selectMethod.handler({ target, accountId: 'a' }, ctx)).rejects.toThrow(
    'Update agy to 1.5.16+ to switch accounts (found 1.5.14).'
  )
  expect((await store.read()).selectedAccountId).toBe('b')

  const systemDefault = await selectMethod.handler({ target, accountId: null }, ctx)
  expect(systemDefault).toMatchObject({ selectedAccountId: null, profileAccounts: true })
  expect((await store.read()).selectedAccountId).toBeNull()
  expect(await paths.readAntigravityHostPointer(data)).toEqual({ kind: 'system-default' })

  await expect(store.select('a')).rejects.toThrow(
    'Update agy to 1.5.16+ to switch accounts (found 1.5.14).'
  )
  expect((await store.read()).selectedAccountId).toBeNull()
})

it('prevents delayed managed select from undoing System default and fails closed on post-probe abort', async () => {
  await signIn('a')
  await signIn('b')
  const store = profileAccounts()
  const probe = vi.mocked(capabilities.probeAgyIsolationCapability)
  const deferred = Promise.withResolvers<capabilities.AgyIsolationCapability>()
  probe.mockImplementationOnce(() => deferred.promise)

  const pendingA = store.select('a')
  const systemDefault = await store.select(null)
  expect(systemDefault.state.selectedAccountId).toBeNull()
  expect(probe).toHaveBeenCalledTimes(1)

  deferred.resolve({
    status: 'supported',
    binaryPath: await fs.realpath(process.execPath),
    version: '1.5.30',
    supportsUnified: true
  })
  const lateA = await pendingA
  expect(lateA.changed).toBe(false)
  expect((await store.read()).selectedAccountId).toBeNull()
  expect(await paths.readAntigravityHostPointer(data)).toEqual({ kind: 'system-default' })
  expect(sel.current()).toBe('')

  await store.select('b')
  const controller = new AbortController()
  probe.mockImplementationOnce(async () => {
    controller.abort(new DOMException('Aborted after probe', 'AbortError'))
    return {
      status: 'supported',
      binaryPath: await fs.realpath(process.execPath),
      version: '1.5.30',
      supportsUnified: true
    }
  })
  await expect(store.select('a', undefined, { signal: controller.signal })).rejects.toThrow(
    'Aborted after probe'
  )
  expect((await store.read()).selectedAccountId).toBe('b')
})

it('strips untrusted version build/prerelease suffixes from selection errors', async () => {
  await signIn('a')
  await signIn('b')
  const store = profileAccounts()
  vi.mocked(capabilities.probeAgyIsolationCapability).mockResolvedValueOnce({
    status: 'unsupported-version',
    version: '1.5.14+ya29.SyntheticCredential123'
  })
  const err = await store.select('a').catch((e: unknown) => e)
  expect(err).toBeInstanceOf(AgyUnsupportedVersionError)
  if (!(err instanceof AgyUnsupportedVersionError)) {
    throw new Error('Expected AgyUnsupportedVersionError')
  }
  expect(err.message).toBe('Update agy to 1.5.16+ to switch accounts (found 1.5.14).')
  expect(err.message).not.toContain('SyntheticCredential123')
  expect(new AgyUnsupportedVersionError('999999.0.0', 'switch accounts').message).toBe(
    'Update agy to 1.5.16+ to switch accounts.'
  )
})

it('refuses bare host discovery results without probing PATH or mutating selection', async () => {
  await signIn('a')
  const bDir = await signIn('b')
  const store = profileAccounts()
  const binDir = join(data, 'excluded-bin')
  await mkdir(binDir, { recursive: true })
  const fakeAgy = join(binDir, process.platform === 'win32' ? 'agy.exe' : 'agy')
  await writeFile(fakeAgy, '#!/bin/sh\n', { mode: 0o755 })
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  const probe = vi.mocked(capabilities.probeAgyIsolationCapability)
  probe.mockClear()
  const settings = getDefaultSettings(data)
  vi.spyOn(launchSupport, 'resolveHostStructuredAgentLaunchEnvironment').mockResolvedValue({
    HOME: data,
    PATH: binDir
  })
  vi.spyOn(acpLaunch, 'acpHostBackendInput').mockResolvedValue({
    command: 'agy',
    env: { HOME: data, PATH: binDir },
    envToDelete: [],
    homePath: data,
    stateDirectory: data,
    settings,
    startsProgram: true
  })
  const selectMethod = ANTIGRAVITY_ACCOUNT_METHODS.find(
    (m) => m.name === 'accounts.antigravitySelect'
  )!
  const partialRuntime = { requireStore: () => ({ getSettings: () => settings }) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only requireStore is used before preflight rejects.
  const runtime = partialRuntime as unknown as RpcContext['runtime']
  await expect(
    selectMethod.handler({ target, accountId: 'a' }, { clientId: 'desktop-renderer', runtime })
  ).rejects.toThrow('This agy installation cannot isolate accounts.')
  expect(probe).not.toHaveBeenCalled()
  expect((await store.read()).selectedAccountId).toBe('b')
  expect(await text(pointer())).toBe(bDir)
})

it('walks synthetic PATH once during managed Select by reusing preflight launch input', async () => {
  await signIn('a')
  await signIn('b')
  const pathRoot = join(data, 'path-walk')
  const dirs: string[] = []
  for (let i = 0; i < 100; i++) {
    const dir = join(pathRoot, `d${i}`)
    await mkdir(dir, { recursive: true })
    dirs.push(dir)
  }
  const agyName = process.platform === 'win32' ? 'agy.exe' : 'agy'
  await writeFile(join(dirs[99]!, agyName), '#!/bin/sh\n', { mode: 0o755 })
  const syntheticPath = dirs.join(delimiter)
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  vi.spyOn(chatRoute, 'antigravityAgySignIn').mockResolvedValue('signedIn')
  const settings = getDefaultSettings(data)
  vi.spyOn(launchSupport, 'resolveHostStructuredAgentLaunchEnvironment').mockResolvedValue({
    HOME: data,
    PATH: syntheticPath
  })
  const realStat = fs.stat
  let misses = 0
  vi.spyOn(fs, 'stat').mockImplementation(async (p, ...rest) => {
    try {
      return await realStat(p, ...rest)
    } catch (error) {
      if (String(p).startsWith(pathRoot)) {
        misses += 1
      }
      throw error
    }
  })
  const selectMethod = ANTIGRAVITY_ACCOUNT_METHODS.find(
    (m) => m.name === 'accounts.antigravitySelect'
  )!
  const partialRuntime = { requireStore: () => ({ getSettings: () => settings }) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat sign-in is stubbed and only requireStore is used.
  const runtime = partialRuntime as unknown as RpcContext['runtime']
  const res = await selectMethod.handler(
    { target, accountId: 'a' },
    { clientId: 'desktop-renderer', runtime }
  )
  expect(res).toMatchObject({ selectedAccountId: 'a', agyInstalled: true, profileAccounts: true })
  expect(misses).toBe(99)

  // Warm repeat also walks PATH once (99 misses, not 198).
  misses = 0
  const warm = await selectMethod.handler(
    { target, accountId: 'a' },
    { clientId: 'desktop-renderer', runtime }
  )
  expect(warm).toMatchObject({ selectedAccountId: 'a', agyInstalled: true })
  expect(misses).toBe(99)

  // Changing PATH/settings invalidates reuse and performs fresh discovery during response enrichment.
  misses = 0
  vi.mocked(capabilities.probeAgyIsolationCapability).mockImplementationOnce(async () => {
    vi.stubEnv('PATH', syntheticPath)
    return {
      status: 'supported',
      binaryPath: join(dirs[99]!, agyName),
      version: '1.5.30',
      supportsUnified: true
    }
  })
  const changed = await selectMethod.handler(
    { target, accountId: 'b' },
    { clientId: 'desktop-renderer', runtime }
  )
  expect(changed).toMatchObject({ selectedAccountId: 'b', agyInstalled: true })
  expect(misses).toBe(198)
})
