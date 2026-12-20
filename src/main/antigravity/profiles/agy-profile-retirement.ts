import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { InFlightPromiseDedupe } from '../../../shared/concurrency/in-flight-promise-dedupe'
import { mapWithConcurrencyUntilFailure as bounded } from '../../../shared/concurrency/map-with-concurrency'
import { profileIndex } from './agy-profile-launch'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { constants, watch, type FSWatcher } from 'node:fs'
import { open, readdir, readlink, rmdir, stat, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { forgetChallenge } from '../../rate-limits/providers/antigravity/antigravity-profile-usage'
import { AGY_HOST_SELECTION as selection } from '../agy-account-selection'
import { antigravitySessionSlotsRoot } from '../agy-stranded-login'
import { ANTIGRAVITY_LAUNCH_GATE } from '../antigravity-chat-account'
import { openPinnedSubdirectory } from '../antigravity-orca-home-config-sync'
import { privateFile } from './antigravity-history-destination'
import { privateEntry, generationCache } from '../antigravity-private-file'
import { isAgyLoginArtifactFileName } from '../native-credential-slot'
import { withCredentialLock, withProfileLock } from './antigravity-profile-lock'
import { profileAccounts, type ProfileAccounts } from './antigravity-profile-accounts'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import * as paths from './antigravity-profile-paths'
const { profileDirectoryIdentity: identity, ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME: app } = paths
const idle = (id: string) => assert(!selection.hasTrackedProcess(id), 'Close running sessions.')
const prune = (dir: string) =>
  rmdir(dir).catch((e: NodeJS.ErrnoException) => {
    assert(['ENOENT', 'ENOTEMPTY', 'EEXIST', 'ENOTDIR'].includes(e.code ?? ''), e)
  })
const options = { create: false, rejectLinks: true }
const retries = new Map<string, Map<string, string>>()
const { stamp } = paths
const fenced = new Map<string, string>()
async function scrub(data: string, name: string, key: string, prepare?: () => Promise<void>) {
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
  async function visit(parent: Pin, ...parts: string[]): Promise<void> {
    const kind = parts.at(-1)!
    const [path, local] = [join(parent.dirPath, kind), join(root, ...parts)]
    const slot = parts.length === 3 && parts[1] === slots
    const login = slot || (parts.length === 2 && kind !== slots)
    const e = await privateEntry(path)
    if (!e || (slot && e.isFile())) {
      return
    }
    if (login && cache.get(local) === stamp(e)) {
      const child = await privateEntry(join(path, 'cache'))
      if (!child || cache.get(join(local, 'cache')) === stamp(child)) {
        return
      }
    }
    cache.delete(local)
    await using pin = await hold(parts)
    const base = pin.dirPath
    const check = async () => {
      assert.equal(await identity(dir), key)
      await pin.assertStillContained()
      const held = await stat(base, { bigint: true })
      assert(held.dev === e.dev && held.ino === e.ino && held.dev === device)
      return stamp(held)
    }
    await check()
    const listing = parts.length === 1 || (parts.length === 2 && kind === slots)
    const entries = parts.length === 1 ? [slots, app] : await readdir(base)
    const staging = '.orca-credential-switch'
    const nested = login ? ['cache', staging] : kind === staging ? ['archive'] : []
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
    if (!listing) {
      const before = await check()
      const left = await readdir(base)
      for (const child of nested.filter((n) => left.includes(n))) {
        const current = await privateEntry(join(base, child))
        assert(current && cache.get(join(local, child)) === stamp(current))
      }
      assert(before === (await check()) && !left.some(artifact))
      const keep = left.includes('brain') || left.includes('conversations')
      if (login && !keep && (slot || !(await privateEntry(join(parent.dirPath, slots))))) {
        const link = join(base, 'plugin_bin')
        const entry = await privateEntry(link)
        const own = join(dir, app, 'plugin_bin')
        await check()
        if (slot && entry?.isSymbolicLink() && resolve(local, await readlink(link)) === own) {
          await check()
          assert.equal(stamp((await privateEntry(link))!), stamp(entry))
          await unlink(link)
        }
        await (!slot && entry?.isDirectory() && prune(link))
        await (left.includes('installation_id') && remove('installation_id'))
      }
      void (left.length && !left.includes(staging) && cache.set(local, before))
    }
    await (parts.length > 1 && parent.assertStillContained().then(() => prune(path)))
  }
  await using pin = await hold([])
  const clean = () => visit(pin, name)
  await (prepare ? withCredentialLock(dir, () => prepare().then(clean)) : clean())
  const path = join(pin.dirPath, name)
  assert.equal(await identity(path), key)
  await pin.assertStillContained()
  await prune(path)
  retries.delete(name)
}
type Row = ProfileAccounts['accounts'][number]
async function retire(state: ProfileAccounts, rows: Row[], explicit = false) {
  const data = getProfileUserDataPath()
  const store = profileAccounts(data)
  const done = new Set<string>()
  const selected = state.selectedAccountId
  const currentRevision = (s: ProfileAccounts) => assert.equal(s.revision, state.revision)
  for (const { id, retiring, needsReauth } of rows) {
    const dir = paths.antigravityProfileDir(data, id)
    const clean = async () => {
      idle(id)
      currentRevision(await store.read())
      if (needsReauth && !(await privateEntry(dir))) {
        return
      }
      await (retiring ? undefined : paths.requireAntigravityProfile(data, id, homedir()))
      const key = retiring ?? (await identity(dir))
      await scrub(data, id, key, async () => {
        assert.equal(await identity(dir), key)
        await paths.assertCommitted(dir)
        if (!retiring) {
          const marked = { ...state.byId.get(id)!, needsReauth: true, retiring: key }
          state = await store.edit((current) => {
            currentRevision(current)
            idle(id)
            const accounts = current.accounts.map((a) => (a.id === id ? marked : a))
            return { accounts, selectedAccountId: selected === id ? null : selected }
          })
        }
        fenced.set(id, key)
        idle(id)
      })
    }
    try {
      await paths.withAntigravityProfileLock(dir, () => withProfileLock(dirname(dir), dir, clean))
      forgetChallenge(dir)
      done.add(id)
    } catch (error) {
      assert(!explicit, error instanceof Error ? error : String(error))
    }
  }
  const finish = (current: ProfileAccounts) => {
    currentRevision(current)
    done.forEach(idle)
    const accounts = current.accounts.filter((a) => !done.has(a.id))
    return { accounts, selectedAccountId: selected && done.has(selected) ? null : selected }
  }
  const result = done.size ? await store.edit(finish) : state
  done.forEach((id) => fenced.delete(id))
  return result
}
const run = (state: ProfileAccounts, rows: Row[], manual = false) => {
  const work = () => retire(state, rows, manual)
  const safe = rows.every((r) => r.retiring && fenced.get(r.id) === r.retiring)
  return safe ? work() : ANTIGRAVITY_LAUNCH_GATE.run(async () => {}, work, { stopRetained: false })
}
export async function removeProfile(id: string) {
  const state = await profileAccounts().read()
  const row = state.byId.get(id) ?? assert.fail('Antigravity account changed.')
  return run(state, [row], true)
}
let scanned: string | undefined
let legacy = new Set<string>()
const pending = new WeakMap<ProfileAccounts, Row[]>()
export async function recoverRetirements() {
  const state = await profileAccounts().rebuildPointer()
  const data = getProfileUserDataPath()
  const root = paths.antigravityProfilesRoot(data)
  const rows = pending.get(state) ?? state.accounts.filter((a) => a.retiring)
  pending.set(state, rows)
  if (scanned !== root) {
    legacy = new Set((await readdir(root)).filter((n) => /^\.removed-[\da-f-]{36}$/i.test(n)))
    scanned = root
  }
  for (const name of legacy) {
    const path = join(root, name)
    const clean = async () => (await privateEntry(path)) && scrub(data, name, await identity(path))
    await clean().then(() => legacy.delete(name), Boolean)
  }
  retries.forEach((_, id) => !state.byId.get(id)?.retiring && !legacy.has(id) && retries.delete(id))
  fenced.forEach((v, id) => state.byId.get(id)?.retiring !== v && fenced.delete(id))
  const eligible = rows.filter((r) => !selection.hasTrackedProcess(r.id))
  await (eligible.length && run(state, eligible))
}
export function skipAbsent(e: unknown, parent?: string) {
  const stale = parent && indexes.get(dirname(dirname(parent)))?.get(parent)
  void (stale && (stale.gen = ''))
  const skip = isDefinitiveAbsence(e) || e instanceof paths.AntigravityProfilePathError
  assert(skip, e instanceof Error ? e : String(e))
}
type History = { gen: string; key: string; slots: Set<string>; watcher?: FSWatcher }
type Index = Map<string, History>
const indexes = new Map<string, Index>()
const builds = new InFlightPromiseDedupe<Index>(0)
const inventory = generationCache<string[]>()
export async function retiredSlots(data: string, chat: string, signal?: AbortSignal) {
  const { root, load } = profileIndex(data)
  const live = await load()
  if (!live) {
    return []
  }
  const info = (await privateEntry(root))!
  const gen = stamp(info)
  const build = builds.run(`${root}:${gen}:${live.revision}`, async () => {
    const current = indexes.get(root) ?? new Map<string, History>()
    const names = await inventory(root, info, () => readdir(root))
    const valid = (id: string) => paths.isValidAntigravityAccountId(id) && !live.byId.has(id)
    const parent = (id: string) => antigravitySessionSlotsRoot(join(root, id))
    const parents = new Set(names.filter(valid).map(parent))
    indexes.set(root, current)
    const drop = (path: string) => {
      current.get(path)?.watcher?.close()
      current.delete(path)
    }
    current.forEach((_, path) => !parents.has(path) && drop(path))
    const refresh = async (path: string) => {
      const prev = current.get(path)
      try {
        await paths.privateDirectory(dirname(path), false)
        await paths.privateDirectory(path, false)
        const key = stamp((await privateEntry(path))!)
        if (prev?.watcher && prev.key === key) {
          prev.gen = gen
          return
        }
        drop(path)
        const h: History = { gen, key, slots: new Set() }
        const invalidate = () => Object.assign(h, { gen: '', key: '' })
        try {
          h.watcher = watch(path, { persistent: false }, invalidate).on('error', invalidate)
        } catch {
          invalidate()
        }
        current.set(path, h)
        h.slots = new Set(await readdir(path))
      } catch (e) {
        drop(path)
        skipAbsent(e)
      }
    }
    const stale = (path: string) => current.get(path)?.gen !== gen
    await bounded([...parents].filter(stale), 32, refresh)
    return current
  })
  const index = await waitForPromiseWithSignal(build, signal)
  return [...index].filter(([, h]) => h.slots.has(chat)).map(([path]) => path)
}
