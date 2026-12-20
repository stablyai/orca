import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { constants } from 'node:fs'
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

const identity = paths.profileDirectoryIdentity
const idle = (id: string) =>
  assert(!AGY_HOST_SELECTION.hasTrackedProcess(id), 'Close running sessions.')
const prune = (dir: string) =>
  rmdir(dir).catch((e: NodeJS.ErrnoException) => {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(e.code ?? '')) {
      throw e
    }
  })
const options = { create: false, rejectLinks: true }
const retries = new Map<string, string[][]>()
async function scrub(data: string, name: string, key: string) {
  const root = paths.antigravityProfilesRoot(data)
  const dir = join(root, name)
  const app = paths.ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME
  const slots = basename(antigravitySessionSlotsRoot(dir))
  const device = (await stat(root, { bigint: true })).dev
  const queue = retries.get(key) ?? [[app], [slots]]
  retries.set(key, queue)
  while (queue.length) {
    const parts = queue.at(-1)!
    const pin = await openPinnedSubdirectory(data, [basename(root), name, ...parts], options)
    if (!pin) {
      queue.pop()
      continue
    }
    try {
      const held = await stat(pin.dirPath, { bigint: true })
      assert.equal(held.dev, device)
      const check = async () => {
        assert.equal(await identity(dir), key)
        await pin.assertStillContained()
        const parent = await privateEntry(join(dir, ...parts))
        assert(parent?.dev === held.dev && parent.ino === held.ino)
      }
      await check()
      const children: string[][] = []
      const kind = parts.at(-1)
      const login = parts.length === (parts[0] === app ? 1 : 2)
      const inventory = parts.length === 1 && kind === slots
      for (const entry of await readdir(pin.dirPath, { withFileTypes: true })) {
        const file = entry.name
        if (
          inventory
            ? entry.isDirectory() || entry.isSymbolicLink()
            : login
              ? ['cache', '.orca-credential-switch'].includes(file)
              : kind === '.orca-credential-switch' && file === 'archive'
        ) {
          children.push([...parts, file])
        } else if (
          !inventory &&
          (!login && kind === 'cache'
            ? file === 'acp-auth-state.json'
            : isAgyLoginArtifactFileName(file) ||
              /^mcp_oauth_tokens\.json(?:\.\d+\.[0-9a-f]{16}\.tmp)?$/.test(file) ||
              (!login && /^antigravity-oauth-token(?:-unified)?\./.test(file)))
        ) {
          const path = join(pin.dirPath, file)
          if (process.platform !== 'linux') {
            const before = await privateEntry(path)
            assert(before && before.isFile() && before.nlink === 1n)
            const handle = await open(path, constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0))
            try {
              const f = await handle.stat({ bigint: true })
              assert(f.isFile() && f.nlink === 1n && f.dev === before.dev && f.ino === before.ino)
              await check()
              await handle.truncate(0)
            } finally {
              await handle.close()
            }
          }
          await check()
          await unlink(path)
        }
      }
      queue.pop()
      children.toReversed().forEach((child) => queue.push(child))
    } finally {
      await pin.close()
    }
  }
  retries.delete(key)
  assert.equal(await identity(dir), key)
  await prune(join(dir, app))
  await prune(join(dir, slots))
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
      if (!retiring) {
        await paths.requireAntigravityProfile(data, id, homedir())
      }
      const key = retiring ?? (await identity(dir))
      await withCredentialLock(dir, async () => {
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
        await scrub(data, id, key)
      })
      assert.equal(await identity(dir), key)
      await prune(dir)
    }
    try {
      await paths.withAntigravityProfileLock(dir, () => withProfileLock(root, dir, clean))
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
  if (scanned !== root) {
    legacy = new Set((await readdir(root)).filter((n) => /^\.removed-[\da-f-]{36}$/i.test(n)))
    scanned = root
  }
  for (const name of legacy) {
    try {
      const dir = join(root, name)
      await scrub(data, name, await identity(dir))
      await prune(dir)
      legacy.delete(name)
    } catch {
      continue
    }
  }
  if (rows.length) {
    await run(state, rows)
  }
}
