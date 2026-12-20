import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { lock } from '../../../shared/filesystem/file-lock'
import { privateDirectoryLock } from '../../../shared/filesystem/private-directory-lock'
import * as gate from '../../../shared/shell/launch/agents/agy-shell-function'
import * as rpcParams from '../../../shared/rpc-contract/accounts/antigravity-accounts-params'
import * as secrets from '../../../shared/secure-storage/secret-store'
import * as durable from '../../filesystem/durable-file-write'
import * as roots from '../../orca-profiles/profile-storage-paths'
import type { RpcContext } from '../../runtime/rpc/core'
import { ANTIGRAVITY_ACCOUNT_METHODS } from '../../runtime/rpc/methods/accounts/antigravity-accounts'
import * as chatBackend from '../../runtime/rpc/methods/accounts/antigravity-chat-backend'
import { AGY_HOST_SELECTION as sel } from '../agy-account-selection'
import { createEncryptedAntigravityAccountStore } from '../native-account-store'
import { credential } from '../native-account-test-fixtures'
import * as capabilities from './agy-isolation-capability'
import { resolveAgyProfileLaunch, selectedAgyProfile } from './agy-profile-launch'
import { profileAccounts, profileAccountState } from './antigravity-profile-accounts'
import * as credentials from './antigravity-profile-credential'
import { withCredentialLock, withProfileLock } from './antigravity-profile-lock'
import { runProfileLogin, type ProfileLogin } from './antigravity-profile-login'
import * as paths from './antigravity-profile-paths'

const { lstat, mkdir, readFile, rename, utimes, writeFile } = fs
const unix = it.skipIf(process.platform === 'win32')
let data: string
const target = { runtime: 'host' as const, wslDistro: null }
const root = () => join(data, 'antigravity-profiles')
const pointer = () => join(root(), 'selected-host')
const metadata = () => join(root(), '.accounts.json')
const token = (d: string) => join(d, 'antigravity-cli', 'antigravity-oauth-token')
const text = (p: string) => readFile(p, 'utf8')
const ownerJson = (pid: number, id: string) => JSON.stringify({ pid, createdAt: 1, token: id })
const privateGuard =
  (check = async () => {}) =>
  (p: string) =>
    privateDirectoryLock(p, check)
const codeErr = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code })
const msgErr = (p: Promise<unknown>, msg: string) => expect(p).rejects.toThrow(msg)
const assertPending = () => {
  const checks = [selectedAgyProfile(data), profileAccounts().select('a')]
  return Promise.all(checks.map((p) => msgErr(p, 'Pending')))
}
const eio = () => Object.assign(new Error('eio'), { code: 'EIO' })
const decoyDir = () => mkdir(join(data, 'decoy'), { mode: 0o700 }).then(() => join(data, 'decoy'))
const swapTo = async (v: string, d: string) => (
  await rename(v, join(data, 'old')),
  fs.symlink(d, v)
)
const handleProto = (p: string, flag: 'r' | 'w') =>
  fs.open(p, flag).then((s) => s.close().then((): typeof s => Object.getPrototypeOf(s)))
const failDurable = (match: (...a: Parameters<typeof durable.writeFileDurable>) => boolean) => {
  const write = durable.writeFileDurable
  const impl = (...a: Parameters<typeof write>) =>
    match(...a) ? Promise.reject(new Error('disk full')) : write(...a)
  return vi.spyOn(durable, 'writeFileDurable').mockImplementation(impl)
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
  const issuer = 'https://accounts.google.com' as const
  const id = { issuer, email: `${subject}@example.invalid`, subject }
  const write = (_: string, __: Record<string, string>, dir: string) =>
    writeFile(token(dir), credential(subject, 2), { mode: 0o600 }).then(() => null)
  const launch = { command: 'agy', env: { HOME: data, USERPROFILE: data } }
  const sig = new AbortController().signal
  return runProfileLogin({ ...flow, verifyIdentity: async () => id }, launch, sig, write, () => {})
}
beforeEach(async () => {
  data = await fs.mkdtemp(join(tmpdir(), 'agy-accounts-'))
  vi.spyOn(roots, 'getProfileUserDataPath').mockReturnValue(data)
  const binaryPath = await fs.realpath(process.execPath)
  const cap = {
    status: 'supported' as const,
    binaryPath,
    version: '1.5.24',
    supportsUnified: false
  }
  vi.spyOn(capabilities, 'probeAgyIsolationCapability').mockResolvedValue(cap)
})
afterEach(
  () => (
    vi.restoreAllMocks(),
    secrets._resetSecretStoreForTests(),
    fs.rm(data, { recursive: true, force: true })
  )
)
unix('upgrades ordered metadata without substituting System Default', async () => {
  secrets.setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' }),
    encryptString: (v) => Buffer.from(v, 'utf8'),
    decryptString: (b) => b.toString()
  })
  const dir = join(data, 'antigravity-accounts')
  const file = join(dir, 'vault')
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
  const vault = { selectedAccountId: 'a', accountOrder: ['b', 'a'], accounts: ['a', 'b'].map(mk) }
  await createEncryptedAntigravityAccountStore(file).write(vault)
  const [bytes, store] = [await readFile(file), profileAccounts()]
  await fs.chmod(dir, 0)
  try {
    await msgErr(store.read(), 'recovery')
    await Promise.all([metadata(), pointer()].map((p) => codeErr(lstat(p), 'ENOENT')))
  } finally {
    await fs.chmod(dir, 0o700)
  }
  const state = profileAccountState(await store.read())
  const rows = state.accounts.map((a) => [a.id, a.displayName, a.needsReauth])
  expect(rows).toEqual([
    ['b', 'B', true],
    ['a', 'A', true]
  ])
  expect([state.selectedAccountId, state.activeAccountId]).toEqual(['a', null])
  expect(await paths.readAntigravityHostPointer(data)).toMatchObject({ kind: 'invalid' })
  expect(await text(metadata())).not.toMatch(/token|synthetic|credentials|refresh-1/)
  expect(rpcParams.AntigravityChatSignInStartParams.parse({ accountId: 'b' }).accountId).toBe('b')
  await signIn('b', true)
  expect((await profileAccounts().read()).selectedAccountId).toBe('a')
  await signIn('a', true)
  expect(await paths.readAntigravityHostPointer(data)).toMatchObject({ accountId: 'a' })
  const selArg = rpcParams.AntigravityAccountSelectParams.parse({ target, accountId: null })
  await store.select(selArg.accountId)
  expect(await paths.readAntigravityHostPointer(data)).toEqual({ kind: 'system-default' })
  expect((await readFile(file)).equals(bytes)).toBe(true)
})
it('preserves unreadable legacy data and rejects dangling vault links', async () => {
  const dir = join(data, 'antigravity-accounts')
  const file = join(dir, 'vault')
  await mkdir(dir)
  await writeFile(file, 'unreadable', { mode: 0o600 })
  await msgErr(profileAccounts().read(), 'recovery')
  expect(await text(file)).toBe('unreadable')
  if (process.platform !== 'win32') {
    await fs.rm(dir, { recursive: true })
    await fs.symlink(join(data, 'missing'), dir)
    await msgErr(profileAccounts().read(), 'recovery')
    await fs.rm(dir)
    await mkdir(dir)
    await fs.symlink(join(data, 'missing'), file)
    await msgErr(profileAccounts().read(), 'recovery')
    await codeErr(lstat(metadata()), 'ENOENT')
  }
})
unix('requires saved grant with matching identity and repairs missing login', async () => {
  const [dir, store] = [await signIn('a'), profileAccounts()]
  await store.select(null)
  await writeFile(token(dir), credential('a', 2))
  await msgErr(store.select('a'), 'login changed')
  await fs.rm(token(dir))
  await msgErr(store.select('a'), 'private login')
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
  const store = profileAccounts()
  const flow = await store.login()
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
  await (reauth && signIn('a'))
  const flow = await profileAccounts().login(reauth ? 'a' : undefined)
  let pending = ''
  const read = flow.read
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
  await msgErr(resolveAgyProfileLaunch(data, `id:${pending}`, [], { HOME: data }), 'Pending')
  if (reauth) {
    await assertPending()
    await complete(await profileAccounts().login('a'))
    expect((await selectedAgyProfile(data))?.accountId).toBe('a')
  }
})
it('invalidates cached rows on external replacement and rejects a stale sign-in', async () => {
  await signIn('a')
  const store = profileAccounts()
  const stale = await store.login('a')
  const next = join(root(), '.replacement')
  const raw = {
    ...JSON.parse(await text(metadata())),
    revision: 'external',
    selectedAccountId: null
  }
  await writeFile(next, JSON.stringify(raw), { mode: 0o600 })
  await rename(next, metadata())
  expect((await store.read()).selectedAccountId).toBeNull()
  await msgErr(stale.save(stale.account!, stale.account), 'changed')
})
unix('clears the pending marker after in-place rollback', async () => {
  const dir = await signIn('a')
  const flow = await profileAccounts().login('a')
  flow.save = () => Promise.reject(new Error('interrupted'))
  await msgErr(complete(flow), 'interrupted')
  const cur = [await text(token(dir)), (await selectedAgyProfile(data))?.accountId]
  expect(cur).toEqual([credential('a'), 'a'])
})
it('recovers a committed switch after pointer readback fails and keeps repeats silent', async () => {
  const [b, store, read] = [await signIn('b'), profileAccounts(), paths.readPrivate]
  await signIn('a')
  const onRead = (...a: Parameters<typeof read>) =>
    read(...a).then((c) =>
      a[0] === pointer() && c === b ? Promise.reject(new Error('readback')) : c
    )
  const fail = vi.spyOn(paths, 'readPrivate').mockImplementation(onRead)
  await msgErr(store.select('b'), 'pointer publication')
  expect(sel.current()).toBe('a')
  fail.mockRestore()
  const writes = vi.spyOn(durable, 'writeFileDurable')
  expect((await store.select('b')).changed).toBe(false)
  expect([sel.current(), sel.target()]).toEqual(['b', 'b'])
  const revision = sel.selectionRevision()
  expect([(await store.select('b')).changed, sel.selectionRevision()]).toEqual([false, revision])
  expect(writes).not.toHaveBeenCalled()
})
unix('rejects a swapped root before opening the accounts lock', async () => {
  const [decoy, create] = [await decoyDir(), paths.privateDirectory]
  vi.spyOn(paths, 'privateDirectory').mockImplementationOnce(
    async (...a) => (await create(...a), swapTo(root(), decoy))
  )
  await expect(profileAccounts().read()).rejects.toThrow()
  expect(await fs.readdir(decoy)).toEqual([])
})
unix.each([true, false])('leaves replacement lock untouched on release (%s)', async (cred) => {
  const [dir, decoy] = [await signIn('a'), await decoyDir()]
  const sentinel = join(decoy, cred ? '.credential.lock' : '.accounts.lock')
  await writeFile(sentinel, 'safe')
  const swap = () => swapTo(cred ? dir : root(), decoy)
  const op = cred
    ? withCredentialLock(dir, swap)
    : withProfileLock(root(), join(root(), '.accounts'), swap)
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
  await writeFile(decoy, 'safe')
  await utimes(decoy, 1, 1)
  const before = await lstat(decoy)
  const unsafe = (fn: () => Promise<unknown>) =>
    msgErr(withCredentialLock(dir, fn), 'Unsafe private lock')
  await unsafe(() => swapTo(file, decoy))
  await unsafe(async () => {})
  const info = [(await lstat(file)).isSymbolicLink(), (await lstat(decoy)).mtimeMs]
  expect([...info, await text(decoy)]).toEqual([true, before.mtimeMs, 'safe'])
})
it('publishes guards atomically across stale delays and recovers truncated guards', async () => {
  const file = join(data, 'private')
  const [leaf, guard] = [`${file}.lock`, `${file}.lock.reclaim`]
  const deadId = '12345678-1234-4123-8123-1234567890ab'
  const acquire = (retries?: { retries: number; minTimeout: number; maxTimeout: number }) =>
    lock(file, { guard: privateGuard(), ...(retries ? { retries } : {}) })
  const dead = () => writeFile(leaf, ownerJson(2147483647, deadId)).then(() => utimes(leaf, 1, 1))
  const now = Date.now
  let offset = 0
  vi.spyOn(Date, 'now').mockImplementation(() => now() + offset)
  await dead()
  const onLink = pauseFs('link', (_, d) => d === guard)
  const delayedA = acquire()
  await onLink.hit
  await codeErr(lstat(guard), 'ENOENT')
  offset = 15_000
  const releaseB = await acquire()
  onLink.go()
  await Promise.all([codeErr(delayedA, 'ELOCKED'), codeErr(acquire(), 'ELOCKED')])
  await releaseB()
  await dead()
  const onUnlink = pauseFs('unlink', (p) => p === leaf)
  const winner = acquire()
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
  await dead()
  await fs.link(leaf, `${leaf}.tmp-${deadId}`)
  await writeFile(guard, '{"pid":')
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
      await fs.unlink(join(dir, tmp))
      await fs.link(other, join(dir, tmp))
    }
  }
  await msgErr(lock(join(dir, 'p'), { guard: privateGuard(replace) }), 'Unsafe private lock')
  await codeErr(lstat(join(dir, 'p.lock')), 'ENOENT')
  expect((await lstat(other)).nlink).toBe(2)
  vi.spyOn(await handleProto(other, 'r'), 'stat').mockRejectedValueOnce(eio())
  await codeErr(lock(join(statDir, 'p'), { guard: privateGuard() }), 'EIO')
  expect(await fs.readdir(statDir)).toEqual([])
})
it.each([false, true])('retires only its lock after heartbeat EIO (%s)', async (replace) => {
  const file = join(data, 'private.lock')
  vi.spyOn(await handleProto(file, 'w'), 'utimes').mockRejectedValueOnce(eio())
  await fs.unlink(file)
  const lost = Promise.withResolvers<Error>()
  const opts = { guard: privateGuard(), lockfilePath: file, update: 1000 }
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
  await writeFile(pointer(), Buffer.from([0xff]), { mode: 0o600 })
  writes.mockClear()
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
  const dir = join(data, 'sweep')
  await mkdir(dir)
  const [leaf, other] = [join(dir, 'p.lock'), join(dir, 'other')]
  const [dead, pid] = [2147483647, process.pid]
  const tmp = (id: string, base = 'p') => `${base}.lock.tmp-${id}`
  const [d1, d2, d3, d4, lv, lv2, mm, tx, fr, lk, sy] = Array.from({ length: 11 }, randomUUID)
  const seed = (n: string, b: string) =>
    writeFile(join(dir, n), b).then(() => utimes(join(dir, n), 1, 1))
  await Promise.all([
    seed('leg.lock', ownerJson(pid, 'legacy-owner')),
    seed(tmp(d1), ownerJson(dead, d1)),
    seed(tmp(d2), ''),
    seed(tmp(d3), '{"pid":'),
    seed(tmp(d4, randomUUID()), ownerJson(dead, d4)),
    seed(tmp(lv), ownerJson(pid, lv)),
    seed(tmp(lv2), ownerJson(pid, 'legacy-owner')),
    seed(tmp(mm), ownerJson(dead, randomUUID())),
    seed(tmp(tx), 'not-a-lock'),
    writeFile(join(dir, tmp(fr)), ownerJson(dead, fr)),
    seed('other', 'keep')
  ])
  await fs.link(other, `${leaf}.tmp-${lk}`)
  const keep = ['leg.lock', tmp(lv), tmp(lv2), tmp(mm), tmp(tx), tmp(fr), tmp(lk), 'other']
  if (process.platform !== 'win32') {
    await fs.symlink(other, `${leaf}.tmp-${sy}`)
    keep.push(tmp(sy))
  }
  await codeErr(lock(join(dir, 'leg'), { guard: privateGuard() }), 'ELOCKED')
  const run = (name = 'p') => lock(join(dir, name), { guard: privateGuard() }).then((u) => u())
  await run()
  expect((await fs.readdir(dir)).sort()).toEqual(keep.sort())
  await run()
  const [late, x] = [randomUUID(), tmp(randomUUID(), 'x').slice(0, 8)]
  await seed(tmp(late, x), ownerJson(dead, late))
  await run(randomUUID())
  expect(await fs.readdir(dir)).toContain(tmp(late, x))
  for (let i = 0; i < 8; i++) {
    await run(randomUUID())
  }
  expect((await fs.readdir(dir)).sort()).toEqual(keep.sort())
})
