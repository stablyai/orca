import { InFlightPromiseDedupe } from '../../../shared/concurrency/in-flight-promise-dedupe'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { mapWithConcurrencyUntilFailure as bounded } from '../../../shared/concurrency/map-with-concurrency'
import assert from 'node:assert/strict'
import { constants, watch, type BigIntStats, type FSWatcher } from 'node:fs'
import { open, readdir, readlink, rmdir, stat, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { antigravitySessionSlotsRoot } from '../agy-stranded-login'
import { openPinnedSubdirectory } from '../antigravity-orca-home-config-sync'
import { privateFile } from './antigravity-history-destination'
import { privateEntry } from '../antigravity-private-file'
import { isAgyLoginArtifactFileName } from '../native-credential-slot'
import { withCredentialLock, profileLockFailure } from './antigravity-profile-lock'
import type { profileAccounts } from './antigravity-profile-accounts'
import { withFileTransactionLock } from '../../filesystem/file-transaction-lock'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import * as paths from './antigravity-profile-paths'
const { profileDirectoryIdentity: identity, ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME: app } = paths
const prune = (dir: string) =>
  rmdir(dir).catch((e: NodeJS.ErrnoException) => {
    assert(['ENOENT', 'ENOTEMPTY', 'EEXIST', 'ENOTDIR'].includes(e.code ?? ''), e)
  })
const options = { create: false, rejectLinks: true }
async function hold(root: string, ...parts: string[]) {
  const pin = await openPinnedSubdirectory(dirname(root), [basename(root), ...parts], options)
  assert(pin)
  return { ...pin, [Symbol.asyncDispose]: pin.close }
}
type Apply<T> = (file: string) => Promise<T>
export async function accountLedger<T>(root: string, run: Apply<T>, write = false) {
  const [locks, key] = [join(root, '.locks'), await identity(root)]
  await paths.privateDirectory(locks, write)
  await using pin = await hold(root, '.locks')
  const [dir, parent] = [pin.dirPath, await identity(`${pin.dirPath}/.`)]
  const checkParent = async () => {
    await pin.assertStillContained()
    assert((await identity(root)) === key && (await identity(locks)) === parent)
  }
  const [lock, apply] = [join(dir, 'accounts'), () => run(join(dir, 'signed-out.json'))]
  await checkParent()
  return await (write
    ? withFileTransactionLock(lock, apply, { checkParent }).catch(profileLockFailure)
    : apply())
}
export const retries = new Map<string, Map<string, string>>()
const stamp = (e?: BigIntStats) => (e ? [e.dev, e.ino, e.mtimeNs, e.ctimeNs].join('-') : '')
type Prepare = () => Promise<void>
export async function scrub(data: string, name: string, key: string, prepare?: Prepare) {
  const root = paths.antigravityProfilesRoot(data)
  const [dir, device] = [join(root, name), (await privateEntry(root))!.dev]
  const [slots, observed] = [basename(antigravitySessionSlotsRoot(dir)), new Map<string, string>()]
  const cache = retries.get(name) ?? new Map<string, string>()
  retries.set(name, cache)
  type Pin = Awaited<ReturnType<typeof hold>>
  let verifying = false
  async function visit(parent: Pin, ...parts: string[]): Promise<void> {
    const [kind, depth, staging] = [parts.at(-1)!, parts.length, '.orca-credential-switch']
    const [path, local] = [join(parent.dirPath, kind), join(root, ...parts)]
    const [slot, e] = [depth === 3 && parts[1] === slots, await privateEntry(path)]
    const login = slot || (depth === 2 && kind !== slots)
    void (verifying && depth > 1 && observed.set(local, stamp(e)))
    const cached = !verifying && login && cache.get(local) === stamp(e)
    const child = cached && (await privateEntry(join(path, 'cache')))
    const clean = cached && (!child || cache.get(join(local, 'cache')) === stamp(child))
    if (!e || (slot && e.isFile()) || clean) {
      return
    }
    const nested = login ? ['cache', staging] : kind === staging ? ['archive'] : []
    const listing = depth === 1 || (depth === 2 && kind === slots)
    await using pin = await hold(root, ...parts)
    const base = pin.dirPath
    const check = async () => {
      assert.equal(await identity(dir), key)
      await pin.assertStillContained()
      const held = await stat(base, { bigint: true })
      assert(held.dev === e.dev && held.ino === e.ino && held.dev === device)
      return stamp(held)
    }
    const [start, verify] = [await check(), verifying && !listing]
    const entries = depth === 1 ? [slots, app] : verify ? nested : await readdir(base)
    const artifact = (file: string) =>
      !login && kind === 'cache'
        ? file === 'acp-auth-state.json'
        : isAgyLoginArtifactFileName(file) ||
          /^mcp_oauth_tokens\.json(?:\.\d+\.[0-9a-f]{16}\.tmp)?$/.test(file) ||
          (!login && /^antigravity-oauth-token(?:-unified)?\./.test(file))
    const remove = async (file: string) => {
      const [target, generation] = [join(base, file), await check()]
      if (file === 'mcp_oauth_tokens.json' && (await privateEntry(target))?.isSymbolicLink()) {
        await check()
        return unlink(target)
      }
      if (process.platform !== 'linux') {
        const before = (await privateFile(target)) ?? assert.fail()
        const truncate = async () => {
          await using handle = await open(target, constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0))
          assert.deepEqual(await handle.stat({ bigint: true }), before)
          await check()
          assert.deepEqual(await privateFile(target), before)
          assert.equal(await check(), generation)
          await handle.truncate(0)
          return await handle.stat({ bigint: true })
        }
        const after = await truncate()
        await check()
        assert.deepEqual(await privateFile(target), after)
      }
      await unlink(target)
    }
    for (const file of entries) {
      if (listing || nested.includes(file)) {
        await visit(pin, ...parts, file)
      } else if (artifact(file)) {
        await remove(file)
      } else if (login && ['conversations', 'brain'].includes(file)) {
        await check().then(() => prune(join(base, file)))
      }
    }
    if (verifying) {
      return assert(start === (await check()) && (!verify || cache.get(local) === start))
    }
    if (!listing) {
      const left = await readdir(base)
      const keep = left.includes('brain') || left.includes('conversations')
      if (login && !keep && (slot || !(await privateEntry(join(parent.dirPath, slots))))) {
        const [link, own] = [join(base, 'plugin_bin'), join(dir, app, 'plugin_bin')]
        const entry = await privateEntry(link)
        await check()
        const raw = slot && entry?.isSymbolicLink() && (await readlink(link))
        if (raw === own && !raw.split(/[\\/]/).includes('..')) {
          await check()
          assert.equal(stamp((await privateEntry(link))!), stamp(entry!))
          await unlink(link)
        }
        await (!slot && entry?.isDirectory() && prune(link))
        await (left.includes('installation_id') && remove('installation_id'))
      }
      const before = await check()
      assert(!(await readdir(base)).some(artifact) && before === (await check()))
      cache.set(local, before)
    }
    await (depth > 1 && parent.assertStillContained().then(() => prune(path)))
  }
  await using pin = await hold(root)
  const clean = async () => {
    await visit(pin, name)
    retries.delete(name)
    verifying = true
    await visit(pin, name)
  }
  await (prepare ? withCredentialLock(dir, () => prepare().then(clean)) : clean())
  const path = join(pin.dirPath, name)
  assert.equal(await identity(path), key)
  await pin.assertStillContained().then(() => prune(path))
  for (const [path, key] of observed) {
    assert.equal(stamp(await privateEntry(path)), key)
  }
}
export function skipAbsent(e: unknown, parent?: string) {
  void (parent && retiredIndexes.get(dirname(dirname(parent)))?.dirty.add(parent))
  const skip = isDefinitiveAbsence(e) || e instanceof paths.AntigravityProfilePathError
  assert(skip, e instanceof Error ? e : String(e))
}
export const retiredIndexes = new Map<string, ReturnType<typeof historyIndex>>()
function historyIndex({ root, load }: Store) {
  const [waiters, inFlight] = [new Set<() => boolean>(), new InFlightPromiseDedupe<boolean>(0)]
  const active = () => waiters.values().some((fn) => fn()) || (inFlight.clear(), assert.fail())
  const [dirty, bySlot] = [new Set<string>(), new Map<string, Set<string>>()]
  type Parent = { key: string; slots: string[]; watcher?: FSWatcher }
  const [byProfile, loading] = [new Map<string, Parent>(), new Set<string>()]
  const inventory: { watcher?: FSWatcher } = {}
  let [retry, gen, full, opening, tail] = [0, '', true, false, Promise.resolve(false)]
  const close = (item: typeof inventory) => (item.watcher?.close(), (item.watcher = undefined))
  function monitor(item: typeof inventory, dir: string, mark: (name: string | null) => void) {
    const fail = () => ((retry = Date.now() + 30000), close(item), mark(null))
    const start = async () => watch(dir, { persistent: false }, (_, n) => mark(n)).on('error', fail)
    return Date.now() >= retry && start().then((w) => (item.watcher = w), fail)
  }
  const drop = (path: string, old = byProfile.get(path)) => {
    old?.watcher?.close()
    old?.slots.forEach((slot) => {
      const group = bySlot.get(slot)!
      void (group.delete(path) && !group.size && bySlot.delete(slot))
    })
    byProfile.delete(path)
  }
  async function refresh(path: string, dir = dirname(path), old = byProfile.get(path)) {
    dirty.delete(path)
    loading.add(path)
    const item: Parent = { key: '', slots: [] }
    try {
      const [owner, entry] = [await identity(dir), await privateEntry(path)]
      await (entry && paths.privateDirectory(path, false))
      item.key = `${owner}:${stamp(entry ?? (await privateEntry(dir)))}`
      if (old?.key === item.key && (old.watcher || Date.now() < retry)) {
        return void (!old.watcher && dirty.add(path))
      }
      await monitor(item, entry ? path : dir, () => (inFlight.clear(), dirty.add(path)))
      void (!item.watcher && dirty.add(path))
      if (!entry && (await privateEntry(path))) {
        return void (item.watcher?.close(), await refresh(path))
      }
      item.slots = entry ? await readdir(path) : []
      active()
      drop(path)
      byProfile.set(path, item)
      item.slots.forEach((slot) => bySlot.set(slot, (bySlot.get(slot) ?? new Set()).add(path)))
    } catch (e) {
      item.watcher?.close()
      skipAbsent(e, path)
      drop(path)
    } finally {
      loading.delete(path)
    }
  }
  const parent = (id: string) => antigravitySessionSlotsRoot(join(root, id))
  const changed = (name: string | null) => {
    const path = name && parent(name)
    const known = path && (byProfile.has(path) || loading.has(path))
    void ((path ? known && dirty.add(path) : (full = true)) && inFlight.clear())
  }
  async function run() {
    const live = await load()
    active()
    const e = live ? await privateEntry(root) : undefined
    void (e && !gen.startsWith(`${e.dev}-${e.ino}-`) && close(inventory))
    const next = stamp(e) + live?.revision
    void (!inventory.watcher && (opening = full = true))
    if (live && e && (gen !== next || (full && (byProfile.size || dirty.size)))) {
      await (opening && monitor(inventory, root, changed))
      const valid = (id: string) => paths.isValidAntigravityAccountId(id) && !live.byId.has(id)
      const parents = new Set((await readdir(root)).filter(valid).map(parent))
      byProfile.forEach((_, path) => !parents.has(path) && drop(path))
      dirty.forEach((path) => !parents.has(path) && dirty.delete(path))
      parents.forEach((path) => (full || !byProfile.get(path)?.watcher) && dirty.add(path))
      full = opening = false
      gen = next
    }
    await (live && bounded([...dirty], 32, (path) => (active(), refresh(path))))
    return !!live
  }
  const cleanup = () => void ((opening || !byProfile.size) && close(inventory))
  const work = () => inFlight.run(root, () => (tail = tail.then(run, run).finally(cleanup)))
  return { dirty, bySlot, work, waiters, inFlight }
}
type Cancel = (() => void) | AbortSignal
type Store = ReturnType<typeof profileAccounts>
export async function retiredSlots(store: Store, chat: string, cancel?: Cancel) {
  const index = retiredIndexes.get(store.root) ?? historyIndex(store)
  retiredIndexes.set(store.root, index)
  const signal = typeof cancel === 'function' ? undefined : cancel
  const check = () => (typeof cancel === 'function' ? cancel() : cancel?.throwIfAborted())
  const alive = () => {
    try {
      return (check(), true)
    } catch {
      return (index.waiters.delete(alive), false)
    }
  }
  index.waiters.add(alive)
  try {
    const ready = await waitForPromiseWithSignal(index.work(), signal)
    return ready ? [...(index.bySlot.get(chat) ?? [])] : []
  } finally {
    index.waiters.delete(alive)
    check()
  }
}
