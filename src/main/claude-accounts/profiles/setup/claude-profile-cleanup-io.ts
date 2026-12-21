import { createHash, randomBytes } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import * as br from '../../../../shared/file-content/node-bounded-file-reader'
import * as ex from '../../../filesystem/exclusive-move-helper'
import { withFileTransactionLock } from '../../../filesystem/file-transaction-lock'
import { linkWithoutReplacing } from '../../../filesystem/link-without-replacing'
import * as paths from '../claude-profile-paths'
import { ClaudeProfileSurfaceError, type ClaudeProfileWarningCode } from '../claude-profile-report'
import * as flt from './claude-profile-legacy-filter'
import { CLEANUP_MAX_BYTES, isPresent, SURFACES } from './claude-profile-cleanup-schema'

export * from './claude-profile-cleanup-schema'
type TxDirIds = { parentDir: string; parentId: string; dir: string; dirId: string }
export type OwnedTxIdentity = TxDirIds & { session?: { held: () => boolean } }
type PubRes = 'written' | 'preserved-higher' | 'unchanged'
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const isReg = (s: BigIntStats) => s.isFile() && !s.isSymbolicLink() && s.nlink === 1n
const idOf = (s: BigIntStats) => `${s.dev}:${s.ino}`
const meta = (s: BigIntStats) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`
const absentNull = (e: unknown) => (isDefinitiveAbsence(e) ? null : Promise.reject(e))
const statNull = (p: string) => fsp.lstat(p, { bigint: true }).catch(absentNull)
const errCode = (e: unknown) => (typeof e === 'object' && e && 'code' in e ? String(e.code) : '')
const isWin = process.platform === 'win32'
const noFlw = (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0)
const READ_FLAGS = constants.O_RDONLY | (isWin ? 0 : noFlw)
const HOLD_MAP = { unlinked: 'retired', absent: 'absent', mismatch: 'conflict' } as const
const markerQueues = new Map<string, Promise<void>>()
const queueKey = (p: string) => (isWin ? resolve(p).toLowerCase() : resolve(p))
const exactBase = (p: string) => fsp.realpath(p).then((r) => basename(r) === basename(p))
const [swallow, rand] = [() => {}, () => randomBytes(6).toString('hex')]
type Code = ClaudeProfileWarningCode
type OpenOpts = { program?: string; spawn?: PipedProcessSpawner }
export const createTxId = (): string => randomBytes(16).toString('hex')
export const surfErr = (c: Code, m: string) => new ClaudeProfileSurfaceError(c, m)
function must(ok: boolean, c: Code, m: string): asserts ok {
  if (!ok) {
    throw surfErr(c, m)
  }
}
export function slotsFor(home: string, dir: string, s: flt.LegacySurface) {
  const [p, y] = [s === 'settings.json' ? 's0' : 's1', s.replace('.json', '-sync.json')]
  const at = (n: string) => join(dir, `${p}-${n}`)
  const sync = join(dirname(home), y)
  return [join(home, s), at('stage'), at('hold'), sync, at('sync-stage'), at('sync-hold')] as const
}
export async function assertRealDir(dir: string): Promise<string> {
  const st = await fsp.lstat(dir, { bigint: true })
  must(st.isDirectory() && !st.isSymbolicLink(), 'retained-conflict', 'Not a real directory')
  return idOf(st)
}
export const verifyOwnedTxPaths = (c: OwnedTxIdentity): Promise<boolean> =>
  dirname(c.dir) !== c.parentDir
    ? Promise.resolve(false)
    : Promise.all([assertRealDir(c.parentDir), assertRealDir(c.dir), exactBase(c.dir)])
        .then(([p, d, ok]) => p === c.parentId && d === c.dirId && ok)
        .catch(() => false)
async function moveNoOverwrite(from: string, to: string): Promise<boolean> {
  const ok = await linkWithoutReplacing(from, to)
  return (await (ok && fsp.unlink(from).catch(swallow)), ok)
}
type UnlinkRes = 'unlinked' | 'absent' | 'mismatch'
type UnlinkVerify = (q: string) => Promise<boolean>
async function isolateUnlink(
  p: string,
  expId: string,
  tx?: OwnedTxIdentity,
  verify?: UnlinkVerify
): Promise<UnlinkRes> {
  const held = () => !tx?.session || tx.session.held()
  const [qp, qpId] = tx
    ? [tx.parentDir, tx.parentId]
    : [dirname(p), await assertRealDir(dirname(p)).catch(() => '')]
  const okPre = tx
    ? held() && dirname(p) === tx.dir && basename(p) !== 'tx.lock' && (await verifyOwnedTxPaths(tx))
    : Boolean(qpId)
  const pre = okPre ? await statNull(p).catch(() => 'err' as const) : ('err' as const)
  if (pre === null || pre === 'err' || !isReg(pre) || idOf(pre) !== expId) {
    return pre === null ? 'absent' : 'mismatch'
  }
  const qDir = join(qp, `.retire-${rand()}`)
  await fsp.mkdir(qDir, { mode: 0o700 })
  const [qDirId, q] = [await assertRealDir(qDir), join(qDir, 'item')]
  try {
    await fsp.rename(p, q)
  } catch (e) {
    return (await fsp.rmdir(qDir).catch(swallow), isDefinitiveAbsence(e) ? 'absent' : 'mismatch')
  }
  const pOk = (await assertRealDir(qp).catch(() => '')) === qpId
  const dOk = (await assertRealDir(qDir).catch(() => '')) === qDirId
  const qSt = await statNull(q).catch(() => 'err' as const)
  const idOk = pOk && dOk && qSt !== null && qSt !== 'err' && isReg(qSt) && idOf(qSt) === expId
  const ok = held() && idOk && (!verify || (await verify(q)))
  await (ok ? fsp.unlink(q) : moveNoOverwrite(q, p).catch(swallow))
  return (await fsp.rmdir(qDir).catch(swallow), ok ? 'unlinked' : 'mismatch')
}
export const unlinkVerifiedOwnedFile = (c: OwnedTxIdentity, p: string, expId: string) =>
  isolateUnlink(p, expId, c)
/** Retires tx.json via 0o700 quarantine, (dev,ino) and optional lock-held check; never unlinks tx.lock. */
export async function retireCompletedCleanupTx(
  o: OwnedTxIdentity & { txPath: string; txFileId: string }
): Promise<'retired' | 'absent' | 'refused'> {
  const ok = o.txPath === join(o.dir, 'tx.json')
  const r = ok ? await isolateUnlink(o.txPath, o.txFileId, o) : 'mismatch'
  return r === 'unlinked' ? 'retired' : r === 'absent' ? 'absent' : 'refused'
}
export async function openCleanupSession(home: string, opts?: OpenOpts) {
  const [parentDir, dir] = [dirname(home), join(dirname(home), '.cleanup-tx')]
  const lockPath = join(dir, 'tx.lock')
  const okE = (e: unknown) => (errCode(e) === 'EEXIST' ? undefined : Promise.reject(e))
  try {
    const [parentId, homeId] = await Promise.all([assertRealDir(parentDir), assertRealDir(home)])
    await fsp.mkdir(dir, { mode: 0o700 }).catch(okE)
    const dirId = await assertRealDir(dir)
    await (!isWin && fsp.chmod(dir, 0o700))
    await fsp.open(lockPath, 'wx', 0o600).then((fh) => fh.close(), okE)
    const lSt = await fsp.lstat(lockPath, { bigint: true })
    must(isReg(lSt), 'retained-conflict', 'Unsafe lock file')
    const list = SURFACES.flatMap((s) => [...slotsFor(home, dir, s)])
    const session = await ex.openExclusiveMoveSession({ lockPath, paths: list, ...opts })
    const ctx = { parentDir, parentId, dir, dirId }
    return { ...ctx, homeId, lockPath, lockId: idOf(lSt), txPath: join(dir, 'tx.json'), session }
  } catch (e) {
    const k = e instanceof ex.ExclusiveMoveSessionError ? e.kind : ''
    const c = k === 'busy' ? 'locked' : k === 'unsupported' ? 'cross-filesystem' : 'failed'
    const msg = e instanceof Error ? e.message : String(e)
    throw e instanceof ClaudeProfileSurfaceError ? e : surfErr(c, msg)
  }
}
export async function readVerifiedFile(p: string, max = CLEANUP_MAX_BYTES) {
  const [limit, name] = [Math.min(Math.max(0, max), CLEANUP_MAX_BYTES), basename(p)]
  await assertRealDir(dirname(p))
  let fh: fsp.FileHandle | undefined
  try {
    const st = await statNull(p)
    if (!st) {
      return { snap: 'absent' as const }
    }
    must(isReg(st) && (await exactBase(p)), 'retained-conflict', `Unsafe: ${name}`)
    fh = await fsp.open(p, READ_FLAGS)
    const fSt = await fh.stat({ bigint: true })
    must(isReg(fSt) && idOf(fSt) === idOf(st), 'retained-conflict', `Unsafe: ${name}`)
    const { buffer } = await br.readNodeFileHandleWithinLimit(fh, limit, { regularFileOnly: true })
    const after = await fsp.lstat(p, { bigint: true })
    const ok = isReg(after) && meta(after) === meta(st) && BigInt(buffer.length) === st.size
    must(ok, 'locked', `Changed: ${name}`)
    return { raw: buffer, fileId: idOf(st), snap: `${idOf(st)}:${buffer.length}:${sha(buffer)}` }
  } catch (e) {
    const bad = e instanceof br.NodeFileNotRegularError || /^(ELOOP|ENOTDIR)$/.test(errCode(e))
    const msg = e instanceof br.NodeFileReadTooLargeError ? e.message : `Read: ${name}`
    const c = bad ? 'retained-conflict' : 'unreadable'
    throw e instanceof ClaudeProfileSurfaceError ? e : surfErr(c, msg)
  } finally {
    await fh?.close()
  }
}
export async function verifySlot(p: string, exp: string): Promise<'match' | 'absent' | 'mismatch'> {
  if (!isPresent(exp)) {
    const abs = exp === 'absent' && (await statNull(p).catch(() => 'err')) === null
    return abs ? 'match' : 'mismatch'
  }
  const lim = Math.min(Number(exp.split(':')[2]), CLEANUP_MAX_BYTES)
  const chk = (r: { snap: string }) =>
    r.snap === 'absent' ? 'absent' : r.snap === exp ? 'match' : 'mismatch'
  return readVerifiedFile(p, lim).then(chk, () => 'mismatch')
}
export async function assertNoSourceAlias(src: string, targetSnap: string): Promise<void> {
  const st = isPresent(targetSnap) ? await fsp.stat(src, { bigint: true }).catch(() => null) : null
  must(!st || !targetSnap.startsWith(`${idOf(st)}:`), 'retained-conflict', 'Source/target alias')
}
const unlinkOwnTemp = (p: string, expId: string) => isolateUnlink(p, expId).catch(swallow)
export async function writeExclusiveFile(p: string, data: Buffer) {
  must(data.length <= CLEANUP_MAX_BYTES, 'unreadable', 'Staged settings exceed limit')
  const fh = await fsp.open(p, 'wx', 0o600)
  let fileId: string | undefined
  try {
    fileId = idOf(await fh.stat({ bigint: true }))
    await fh.writeFile(data)
    await fh.sync()
    await fh.close()
    return { fileId, snap: `${fileId}:${data.length}:${sha(data)}` }
  } catch (e) {
    await fh.close().catch(swallow)
    await (fileId && unlinkOwnTemp(p, fileId))
    throw e
  }
}
type CommitFn<T> = (t: string, id: string) => Promise<T>
async function stageTemp<T>(base: string, data: Buffer, commit: CommitFn<T>): Promise<T> {
  const tmp = `${base}.${rand()}.tmp`
  const { fileId } = await writeExclusiveFile(tmp, data)
  try {
    await (!isWin && fsp.chmod(tmp, 0o600))
    return await commit(tmp, fileId)
  } finally {
    await unlinkOwnTemp(tmp, fileId)
  }
}
export async function writePrivateJsonAtomic(c: OwnedTxIdentity, p: string, val: unknown) {
  const ok = async () =>
    must(dirname(p) === c.dir && (await verifyOwnedTxPaths(c)), 'retained-conflict', 'Tx dir')
  await ok()
  const body = Buffer.from(`${JSON.stringify(val)}\n`, 'utf8')
  return stageTemp(p, body, async (tmp, id) => (await ok(), await fsp.rename(tmp, p), id))
}
const verDone = (v: number | null, w: number): PubRes | null =>
  (v ?? 0) < w ? null : v === w ? 'unchanged' : 'preserved-higher'
/** Serialized, downgrade-safe async marker publication that never overwrites a higher version. */
export async function publishClaudeProfileMarker(opts: {
  profile: paths.ClaudeProfileDescriptor
  cleanupVersion: number
  expectedHomeIdentity?: string
}): Promise<PubRes> {
  const { profile: prof, cleanupVersion: cv, expectedHomeIdentity: exp } = opts
  must(Number.isSafeInteger(cv) && cv >= 1, 'invalid-profile', 'Cleanup version invalid')
  const check = async () => {
    await assertRealDir(dirname(prof.home))
    must(!exp || (await assertRealDir(prof.home)) === exp, 'retained-conflict', 'Home changed')
  }
  await check()
  const mPath = paths.claudeProfileMarkerPath(prof)
  const body = Buffer.from(`${paths.formatProfileMarkerRecord(prof, cv)}\n`, 'utf8')
  const readVer = async (p: string) => {
    const cur = await readVerifiedFile(p, 64 * 1024)
    const obj = cur.raw ? flt.parseStrictProfileJson(cur.raw) : null
    return { cur, live: obj ? paths.validateProfileMarkerObject(obj, prof) : null }
  }
  const swap = async (src: string, want: number, depth = 0): Promise<PubRes> => {
    const put = async (held: string) => {
      const h = await readVer(held).catch(() => null)
      if (!h?.live || depth > 1) {
        return must(await moveNoOverwrite(held, mPath), 'retained-conflict', 'Restore failed')
      }
      const r = await swap(held, h.live.cleanupVersion ?? 0, depth + 1)
      await (r !== 'written' && h.cur.fileId && unlinkOwnTemp(held, h.cur.fileId))
    }
    for (let i = 0; i < 4; i++) {
      await (depth === 0 && check())
      const { cur, live } = await readVer(mPath)
      const done = live ? verDone(live.cleanupVersion, want) : null
      if (done) {
        return done
      }
      if (!cur.raw) {
        if (await moveNoOverwrite(src, mPath)) {
          return 'written'
        }
        continue
      }
      const pr = `${src}.p`
      await ((await linkWithoutReplacing(src, pr)) && fsp.unlink(pr).catch(swallow))
      const held = `${mPath}.${rand()}.held`
      if (!(await fsp.rename(mPath, held).then(() => true, absentNull))) {
        continue
      }
      const onErr = async (e: unknown) => (await put(held).catch(swallow), Promise.reject(e))
      if (
        (await verifySlot(held, cur.snap)) === 'match' &&
        (await moveNoOverwrite(src, mPath).catch(onErr))
      ) {
        return (await fsp.unlink(held).catch(swallow), 'written')
      }
      await put(held)
    }
    throw surfErr('retained-conflict', 'Claude profile marker kept changing')
  }
  return runKeyedSerializedOperation(markerQueues, queueKey(mPath), () =>
    withFileTransactionLock(mPath, async () => {
      await check()
      const { live } = await readVer(mPath)
      const done = live ? verDone(live.cleanupVersion, cv) : null
      return done ?? stageTemp(mPath, body, (t) => swap(t, cv))
    })
  )
}
export async function inspectOldDraft(home: string, s: flt.LegacySurface) {
  const b = join(dirname(home), `${s}.provider-cleanup-v1`)
  const pend = await statNull(`${b}.pending`).then(Boolean, () => true)
  const st = pend ? null : await statNull(b).catch(() => 'bad' as const)
  return pend ? 'pending' : !st ? 'none' : st !== 'bad' && isReg(st) ? 'done' : 'pending'
}
export async function restoreHold(session: ex.ExclusiveMoveSession, hold: string, target: string) {
  const st = await statNull(hold).catch(() => 'bad' as const)
  return st === null || (st !== 'bad' && isReg(st) && (await session.move(hold, target)).ok)
}
/** Isolate and re-verify held bytes/identity before unlink; mismatches restore as `'conflict'`. */
export async function retireHold(ctx: OwnedTxIdentity, hold: string, expSnap: string) {
  const [dev, ino] = expSnap.split(':')
  const chk = async (q: string) => (await verifySlot(q, expSnap)) === 'match'
  return !isPresent(expSnap)
    ? ('absent' as const)
    : HOLD_MAP[await isolateUnlink(hold, `${dev}:${ino}`, ctx, chk)]
}
