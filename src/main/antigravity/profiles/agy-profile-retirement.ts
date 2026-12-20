import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { constants, type BigIntStats } from 'node:fs'
import { open, readdir, rmdir, stat, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { forgetChallenge } from '../../rate-limits/providers/antigravity/antigravity-profile-usage'
import { AGY_HOST_SELECTION as selection } from '../agy-account-selection'
import { antigravitySessionSlotsRoot } from '../agy-stranded-login'
import { ANTIGRAVITY_LAUNCH_GATE } from '../antigravity-chat-account'
import { openPinnedSubdirectory } from '../antigravity-orca-home-config-sync'
import { privateFile } from './antigravity-history-destination'
import { mapWithConcurrencyUntilFailure as bounded } from '../../../shared/concurrency/map-with-concurrency'
import { privateEntry } from '../antigravity-private-file'
import { isAgyLoginArtifactFileName } from '../native-credential-slot'
import { withCredentialLock, withProfileLock } from './antigravity-profile-lock'
import { profileAccounts, type ProfileAccounts } from './antigravity-profile-accounts'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { profileIndex } from './agy-profile-index'
import * as paths from './antigravity-profile-paths'
const { profileDirectoryIdentity: identity, ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME: app } = paths
const idle = (id: string) => assert(!selection.hasTrackedProcess(id), 'Close running sessions.')
const prune = (dir: string) =>
  rmdir(dir).catch((e: NodeJS.ErrnoException) => {
    assert(['ENOENT', 'ENOTEMPTY', 'EEXIST', 'ENOTDIR'].includes(e.code ?? ''), e)
  })
const options = { create: false, rejectLinks: true }
const retries = new Map<string, Map<string, string>>()
const stamp = (e: BigIntStats) => [e.dev, e.ino, e.mtimeNs, e.ctimeNs].join('-')
async function scrub(data: string, name: string, key: string, prepare?: () => Promise<void>) {
  const root = paths.antigravityProfilesRoot(data)
  const dir = join(root, name)
  const device = (await privateEntry(root))!.dev
  const slots = basename(antigravitySessionSlotsRoot(dir))
  const cache = retries.get(name) ?? new Map<string, string>()
  retries.set(name, cache)
  const hold = async (parts: string[]) =>
    (await openPinnedSubdirectory(data, [basename(root), ...parts], options)) ?? assert.fail()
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
    if (cache.get(local) === stamp(e)) {
      const child = await privateEntry(join(path, 'cache'))
      if (!child || cache.get(join(local, 'cache')) === stamp(child)) {
        return
      }
    }
    cache.delete(local)
    const pin = await hold(parts)
    const base = pin.dirPath
    try {
      const info = () => stat(base, { bigint: true })
      const held = await info()
      assert(held.dev === e.dev && held.ino === e.ino && held.dev === device)
      const check = async () => {
        assert.equal(await identity(dir), key)
        await pin.assertStillContained()
      }
      await check()
      const listing = parts.length === 2 && kind === slots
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
        await check()
        if (process.platform !== 'linux') {
          const generation = stamp(await info())
          const before = (await privateFile(target)) ?? assert.fail()
          const handle = await open(target, constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0))
          try {
            assert.deepEqual(await handle.stat({ bigint: true }), before)
            await check()
            assert.deepEqual(await privateFile(target), before)
            await check()
            assert.equal(stamp(await info()), generation)
            await handle.truncate(0)
            await check()
            assert.deepEqual(await privateFile(target), await handle.stat({ bigint: true }))
          } finally {
            await handle.close()
          }
        }
        await unlink(target)
      }
      for (const file of entries) {
        if (parts.length === 1 || listing || nested.includes(file)) {
          await visit(pin, ...parts, file)
        } else if (artifact(file)) {
          await remove(file)
        } else if (login && ['conversations', 'brain'].includes(file)) {
          await check()
          await prune(join(base, file))
        }
      }
      if (login || kind === 'cache') {
        const before = stamp(await info())
        const left = await readdir(base)
        assert(before === stamp(await info()) && !left.some(artifact))
        const keep = left.includes('brain') || left.includes('conversations')
        const seed = login && !keep && left.includes('installation_id')
        if (seed && (slot || !(await privateEntry(join(parent.dirPath, slots))))) {
          await remove('installation_id')
        } else if (left.length && !left.includes(staging)) {
          cache.set(local, before)
        }
      }
      if (parts.length > 1) {
        await parent.assertStillContained()
        await prune(path)
      }
    } finally {
      await pin.close()
    }
  }
  const pin = await hold([])
  try {
    const clean = () => visit(pin, name)
    await (prepare ? withCredentialLock(dir, () => prepare().then(clean)) : clean())
    const path = join(pin.dirPath, name)
    assert.equal(await identity(path), key)
    await pin.assertStillContained()
    await prune(path)
    retries.delete(name)
  } finally {
    await pin.close()
  }
}
type Row = ProfileAccounts['accounts'][number]
async function retire(state: ProfileAccounts, rows: Row[], explicit = false) {
  const data = getProfileUserDataPath()
  const [root, store] = [paths.antigravityProfilesRoot(data), profileAccounts(data)]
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
        idle(id)
      })
    }
    try {
      await paths.withAntigravityProfileLock(dir, () => withProfileLock(root, dir, clean))
      retries.delete(id)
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
  return done.size ? store.edit(finish) : state
}
const run = (state: ProfileAccounts, rows: Row[], manual = false) => {
  const work = () => retire(state, rows, manual)
  return ANTIGRAVITY_LAUNCH_GATE.run(async () => {}, work, { stopRetained: false })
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
    await clean()
      .then(() => legacy.delete(name))
      .catch(() => false)
  }
  retries.forEach((_, id) => !state.byId.get(id)?.retiring && !legacy.has(id) && retries.delete(id))
  await (rows.some(({ id }) => !selection.hasTrackedProcess(id)) && run(state, rows))
}
export function skipAbsent(e: unknown) {
  if (!isDefinitiveAbsence(e) && !(e instanceof paths.AntigravityProfilePathError)) {
    throw e
  }
}
let history: { key: string; slots: Map<string, string[]>; parents: string[]; stamps: string[] }
export async function retiredSlots(data: string, chat: string, check?: () => void) {
  const { root, load } = profileIndex(data)
  const live = await load()
  if (!live) {
    return []
  }
  const key = [root, stamp((await privateEntry(root))!), live.revision].join(':')
  const cached = history?.key === key ? history : undefined
  const retired = (id: string) => paths.isValidAntigravityAccountId(id) && !live.byId.has(id)
  const parent = (id: string) => antigravitySessionSlotsRoot(join(root, id))
  const parents = cached?.parents ?? (await readdir(root)).filter(retired).map(parent)
  const missing = (e: unknown) => (isDefinitiveAbsence(e) ? '' : Promise.reject(e))
  const stamps = await bounded(parents, 32, async (path) => {
    check?.()
    return stat(path, { bigint: true }).then(stamp, missing)
  })
  if (cached && stamps.every((v, i) => cached.stamps[i] === v)) {
    return cached.slots.get(chat) ?? []
  }
  const slots = new Map<string, string[]>()
  for (const path of parents) {
    check?.()
    try {
      await paths.privateDirectory(dirname(path), false)
      await paths.privateDirectory(path, false)
      for (const name of await readdir(path)) {
        check?.()
        const list = slots.get(name) ?? []
        list.push(path)
        slots.set(name, list)
      }
    } catch (e) {
      skipAbsent(e)
    }
  }
  history = { key, slots, parents, stamps }
  return slots.get(chat) ?? []
}
