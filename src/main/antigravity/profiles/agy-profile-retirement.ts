import assert from 'node:assert/strict'
import { constants, type BigIntStats } from 'node:fs'
import { open, readdir, readlink, rmdir, stat, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { antigravitySessionSlotsRoot } from '../agy-stranded-login'
import { openPinnedSubdirectory } from '../antigravity-orca-home-config-sync'
import { privateFile } from './antigravity-history-destination'
import { privateEntry } from '../antigravity-private-file'
import { isAgyLoginArtifactFileName } from '../native-credential-slot'
import { withCredentialLock, profileLockFailure } from './antigravity-profile-lock'
import { withFileTransactionLock } from '../../filesystem/file-transaction-lock'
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
