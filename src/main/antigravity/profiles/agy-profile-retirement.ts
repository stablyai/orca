import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { runKeyedSerializedOperation as serialize } from '../../../shared/concurrency/keyed-serialized-operations'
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
import { withCredentialLock } from './antigravity-profile-lock'
import { profileAccounts } from './antigravity-profile-accounts'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import * as paths from './antigravity-profile-paths'
const { profileDirectoryIdentity: identity, ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME: app } = paths
const prune = (dir: string) =>
  rmdir(dir).catch((e: NodeJS.ErrnoException) => {
    assert(['ENOENT', 'ENOTEMPTY', 'EEXIST', 'ENOTDIR'].includes(e.code ?? ''), e)
  })
const options = { create: false, rejectLinks: true }
export const retries = new Map<string, Map<string, string>>()
const stamp = (e: BigIntStats) => [e.dev, e.ino, e.mtimeNs, e.ctimeNs].join('-')
type Prepare = () => Promise<void>
export async function scrub(data: string, name: string, key: string, prepare?: Prepare) {
  const root = paths.antigravityProfilesRoot(data)
  const dir = join(root, name)
  const device = (await privateEntry(root))!.dev
  const slots = basename(antigravitySessionSlotsRoot(dir))
  const cache = retries.get(name) ?? new Map<string, string>()
  retries.set(name, cache)
  const hold = async (parts: string[]) => {
    const pin = await openPinnedSubdirectory(data, [basename(root), ...parts], options)
    assert(pin)
    return { ...pin, [Symbol.asyncDispose]: pin.close }
  }
  type Pin = Awaited<ReturnType<typeof hold>>
  let verifying = false
  async function visit(parent: Pin, ...parts: string[]): Promise<void> {
    const kind = parts.at(-1)!
    const [path, local] = [join(parent.dirPath, kind), join(root, ...parts)]
    const slot = parts.length === 3 && parts[1] === slots
    const login = slot || (parts.length === 2 && kind !== slots)
    const e = await privateEntry(path)
    if (!e || (slot && e.isFile())) {
      return
    }
    const staging = '.orca-credential-switch'
    const nested = login ? ['cache', staging] : kind === staging ? ['archive'] : []
    const listing = parts.length === 1 || (parts.length === 2 && kind === slots)
    if (!verifying && login && cache.get(local) === stamp(e)) {
      const child = await privateEntry(join(path, 'cache'))
      if (!child || cache.get(join(local, 'cache')) === stamp(child)) {
        return
      }
    }
    await using pin = await hold(parts)
    const base = pin.dirPath
    const check = async () => {
      assert.equal(await identity(dir), key)
      await pin.assertStillContained()
      const held = await stat(base, { bigint: true })
      assert(held.dev === e.dev && held.ino === e.ino && held.dev === device)
      return stamp(held)
    }
    const start = await check()
    const verify = verifying && !listing
    const entries = parts.length === 1 ? [slots, app] : verify ? nested : await readdir(base)
    const artifact = (file: string) =>
      !login && kind === 'cache'
        ? file === 'acp-auth-state.json'
        : isAgyLoginArtifactFileName(file) ||
          /^mcp_oauth_tokens\.json(?:\.\d+\.[0-9a-f]{16}\.tmp)?$/.test(file) ||
          (!login && /^antigravity-oauth-token(?:-unified)?\./.test(file))
    const remove = async (file: string) => {
      const target = join(base, file)
      const generation = await check()
      if (process.platform !== 'linux') {
        const before = (await privateFile(target)) ?? assert.fail()
        const handle = await open(target, constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0))
        let after
        try {
          assert.deepEqual(await handle.stat({ bigint: true }), before)
          await check()
          assert.deepEqual(await privateFile(target), before)
          assert.equal(await check(), generation)
          await handle.truncate(0)
          after = await handle.stat({ bigint: true })
        } finally {
          await handle.close()
        }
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
        await check()
        await prune(join(base, file))
      }
    }
    if (verifying) {
      return assert(start === (await check()) && (!verify || cache.get(local) === start))
    }
    if (!listing) {
      const left = await readdir(base)
      const keep = left.includes('brain') || left.includes('conversations')
      if (login && !keep && (slot || !(await privateEntry(join(parent.dirPath, slots))))) {
        const link = join(base, 'plugin_bin')
        const entry = await privateEntry(link)
        const own = join(dir, app, 'plugin_bin')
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
    await (parts.length > 1 && parent.assertStillContained().then(() => prune(path)))
  }
  await using pin = await hold([])
  const clean = async () => {
    await visit(pin, name)
    verifying = true
    retries.delete(name)
    await visit(pin, name)
  }
  await (prepare ? withCredentialLock(dir, () => prepare().then(clean)) : clean())
  const path = join(pin.dirPath, name)
  assert.equal(await identity(path), key)
  await pin.assertStillContained()
  await prune(path)
}
export function skipAbsent(e: unknown, parent?: string) {
  void (parent && indexes.get(dirname(dirname(parent)))?.dirty.add(parent))
  const skip = isDefinitiveAbsence(e) || e instanceof paths.AntigravityProfilePathError
  assert(skip, e instanceof Error ? e : String(e))
}
const queues = new Map<string, Promise<void>>()
const indexes = new Map<string, ReturnType<typeof historyIndex>>()
function historyIndex() {
  const dirty = new Set<string>()
  const bySlot = new Map<string, Set<string>>()
  type Parent = { key: string; slots: string[]; watcher?: FSWatcher }
  const byProfile = new Map<string, Parent>()
  let retry = 0
  const drop = (path: string) => {
    const old = byProfile.get(path)
    old?.watcher?.close()
    old?.slots.forEach((slot) => {
      const group = bySlot.get(slot)!
      void (group.delete(path) && !group.size && bySlot.delete(slot))
    })
    byProfile.delete(path)
    dirty.delete(path)
  }
  async function refresh(path: string) {
    const profile = dirname(path)
    const item: Parent = { key: '', slots: [] }
    try {
      await paths.privateDirectory(profile, false)
      const entry = await privateEntry(path)
      await (entry && paths.privateDirectory(path, false))
      item.key = stamp(entry ?? (await privateEntry(profile))!)
      const old = byProfile.get(path)
      if (old?.key === item.key && (old.watcher || Date.now() < retry)) {
        return void (old.watcher && dirty.delete(path))
      }
      drop(path)
      const invalidate = () => dirty.add(path)
      const failed = () => {
        retry = Date.now() + 30000
        item.watcher?.close()
        item.watcher = undefined
        invalidate()
      }
      try {
        const opts = { persistent: false }
        if (Date.now() >= retry) {
          item.watcher = watch(entry ? path : profile, opts, invalidate).on('error', failed)
        }
      } catch {
        failed()
      }
      void (!item.watcher && invalidate())
      item.slots = entry ? await readdir(path) : []
      byProfile.set(path, item)
      item.slots.forEach((slot) => bySlot.set(slot, (bySlot.get(slot) ?? new Set()).add(path)))
    } catch (e) {
      item.watcher?.close()
      drop(path)
      dirty.add(path)
      skipAbsent(e)
    }
  }
  return { dirty, bySlot, byProfile, drop, refresh, gen: '', waiters: new Set<() => void>() }
}
type Cancel = (() => void) | AbortSignal
export async function retiredSlots(data: string, chat: string, cancel?: Cancel) {
  const { root, load } = profileAccounts(data)
  const index = indexes.get(root) ?? historyIndex()
  indexes.set(root, index)
  const { waiters, dirty, bySlot, byProfile, drop, refresh } = index
  const controller = new AbortController()
  const signal = typeof cancel === 'function' ? controller.signal : cancel
  const check = () => {
    try {
      void (typeof cancel === 'function' && cancel())
    } catch (e) {
      controller.abort(e)
    }
    void (signal?.aborted && waiters.delete(check))
  }
  waiters.add(check)
  const active = () => (waiters.forEach((fn) => fn()), assert(waiters.size))
  const run = async () => {
    active()
    const live = await load()
    if (!live) {
      return []
    }
    const gen = stamp((await privateEntry(root))!) + live.revision
    if (gen !== index.gen) {
      const valid = (id: string) => paths.isValidAntigravityAccountId(id) && !live.byId.has(id)
      const names = (await readdir(root)).filter(valid)
      const parents = new Set(names.map((id) => antigravitySessionSlotsRoot(join(root, id))))
      byProfile.forEach((_, path) => !parents.has(path) && drop(path))
      dirty.clear()
      parents.forEach((path) => dirty.add(path))
    }
    try {
      await bounded([...dirty], 32, (path) => (active(), refresh(path)))
      active()
      index.gen = gen
      return [...(bySlot.get(chat) ?? [])]
    } catch (e) {
      byProfile.forEach((_, path) => drop(path))
      index.gen = ''
      throw e
    }
  }
  const work = serialize(queues, root, run)
  return waitForPromiseWithSignal(work, signal).finally(() => waiters.delete(check))
}
