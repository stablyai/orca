import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { constants, type BigIntStats } from 'node:fs'
import { open, readdir, rmdir, stat, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { forgetChallenge } from '../../rate-limits/providers/antigravity/antigravity-profile-usage'
import { AGY_HOST_SELECTION } from '../agy-account-selection'
import { antigravitySessionSlotsRoot } from '../agy-stranded-login'
import { ANTIGRAVITY_LAUNCH_GATE } from '../antigravity-chat-account'
import { openPinnedSubdirectory } from '../antigravity-orca-home-config-sync'
import { privateEntry } from '../antigravity-private-file'
import { isAgyLoginArtifactFileName } from '../native-credential-slot'
import { withCredentialLock, withProfileLock } from './antigravity-profile-lock'
import { profileAccounts, type ProfileAccounts } from './antigravity-profile-accounts'
import * as paths from './antigravity-profile-paths'

const { profileDirectoryIdentity: identity, ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME: app } = paths
const idle = (id: string) =>
  assert(!AGY_HOST_SELECTION.hasTrackedProcess(id), 'Close running sessions.')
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
  const device = (await stat(root, { bigint: true })).dev
  const slots = basename(antigravitySessionSlotsRoot(dir))
  const linux = process.platform === 'linux'
  const cache = retries.get(name) ?? new Map<string, string>()
  retries.set(name, cache)
  async function visit(parent: string, ...parts: string[]): Promise<void> {
    const kind = parts.at(-1)!
    const path = join(parent, kind)
    const local = join(root, ...parts)
    const e = await privateEntry(path)
    const slot = parts.length === 3 && parts[1] === slots
    if (!e || (slot && e.isFile()) || cache.get(local) === stamp(e)) {
      return
    }
    const pin = await openPinnedSubdirectory(data, [basename(root), ...parts], options)
    assert(pin)
    const base = pin.dirPath
    try {
      const held = await stat(base, { bigint: true })
      assert(held.dev === e.dev && held.ino === e.ino && held.dev === device)
      const check = async () => {
        assert.equal(await identity(dir), key)
        await pin.assertStillContained()
        const current = await privateEntry(local)
        assert(current?.dev === held.dev && current.ino === held.ino)
      }
      await check()
      let leaf = true
      const listing = parts.length === 2 && kind === slots
      const login = slot || (parts.length === 2 && kind === app)
      const entries = parts.length === 1 ? [slots, app] : await readdir(base)
      for (const file of entries) {
        const target = join(base, file)
        const nested = login
          ? ['cache', '.orca-credential-switch'].includes(file)
          : kind === '.orca-credential-switch' && file === 'archive'
        if (parts.length === 1 || listing || nested) {
          leaf = false
          await visit(base, ...parts, file)
        } else if (linux && login && ['conversations', 'brain'].includes(file)) {
          await prune(target)
        } else if (
          !login && kind === 'cache'
            ? file === 'acp-auth-state.json'
            : isAgyLoginArtifactFileName(file) ||
              /^mcp_oauth_tokens\.json(?:\.\d+\.[0-9a-f]{16}\.tmp)?$/.test(file) ||
              (!login && /^antigravity-oauth-token(?:-unified)?\./.test(file))
        ) {
          if (linux) {
            await check()
            await unlink(target)
            continue
          }
          const before = await privateEntry(target)
          assert(before && before.isFile() && before.nlink === 1n)
          const handle = await open(target, constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0))
          try {
            const f = await handle.stat({ bigint: true })
            assert(f.isFile() && f.nlink === 1n && f.dev === before.dev && f.ino === before.ino)
            await check()
            const current = await privateEntry(target)
            assert(current?.dev === f.dev && current.ino === f.ino && current.nlink === 1n)
            await handle.truncate(0)
            await check()
          } finally {
            await handle.close()
          }
        }
      }
      if (linux && parts.length > 1) {
        const last =
          parts.length === 2 && kind === app && !(await privateEntry(join(parent, slots)))
        if (last && (await readdir(base)).join() === 'installation_id') {
          await unlink(join(base, 'installation_id'))
        }
        await prune(path)
        if (leaf) {
          cache.set(local, stamp(await stat(base, { bigint: true })))
        }
      }
    } finally {
      await pin.close()
    }
  }
  const pin = await openPinnedSubdirectory(data, [basename(root)], options)
  assert(pin)
  try {
    const clean = () => visit(pin.dirPath, name)
    await (prepare ? withCredentialLock(dir, () => prepare().then(clean)) : clean())
    const path = join(pin.dirPath, name)
    assert.equal(await identity(path), key)
    await (linux ? prune(path) : undefined)
    retries.delete(name)
  } finally {
    await pin.close()
  }
}
type Row = ProfileAccounts['accounts'][number]
async function retire(state: ProfileAccounts, rows: Row[], explicit = false) {
  const data = getProfileUserDataPath()
  const root = paths.antigravityProfilesRoot(data)
  const store = profileAccounts(data)
  const done = new Set<string>()
  const selected = state.selectedAccountId
  for (const { id, retiring, needsReauth } of rows) {
    const dir = paths.antigravityProfileDir(data, id)
    const clean = async () => {
      idle(id)
      assert.equal((await store.read()).revision, state.revision)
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
            assert.equal(current.revision, state.revision)
            idle(id)
            return {
              accounts: current.accounts.map((a) => (a.id === id ? marked : a)),
              selectedAccountId: selected === id ? null : selected
            }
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
      if (explicit) {
        throw error
      }
    }
  }
  return done.size
    ? store.edit((current) => {
        assert.equal(current.revision, state.revision)
        for (const id of done) {
          idle(id)
          assert.equal(current.byId.get(id)?.retiring, state.byId.get(id)?.retiring)
        }
        return {
          accounts: current.accounts.filter((a) => !done.has(a.id)),
          selectedAccountId: selected && done.has(selected) ? null : selected
        }
      })
    : state
}
const run = (state: ProfileAccounts, rows: Row[], manual = false) => {
  const work = () => retire(state, rows, manual)
  return ANTIGRAVITY_LAUNCH_GATE.run(async () => {}, work, { stopRetained: false })
}
export async function removeProfile(id: string) {
  const state = await profileAccounts().read()
  const row = state.byId.get(id)
  assert(row, 'Antigravity account changed.')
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
  if (scanned !== root || legacy.size) {
    const names = await readdir(root)
    legacy = new Set(
      names.filter((n) => (scanned === root ? legacy.has(n) : /^\.removed-[\da-f-]{36}$/i.test(n)))
    )
    scanned = root
  }
  for (const id of retries.keys()) {
    if (!state.byId.get(id)?.retiring && !legacy.has(id)) {
      retries.delete(id)
    }
  }
  for (const name of legacy) {
    const clean = async () => scrub(data, name, await identity(join(root, name)))
    await clean()
      .then(() => legacy.delete(name))
      .catch(() => false)
  }
  await (rows.length ? run(state, rows) : undefined)
}
