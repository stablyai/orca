import { createHash, randomBytes } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { runKeyedSerializedOperation as runKeyed } from '../../../../shared/concurrency/keyed-serialized-operations'
import { isDefinitiveAbsence as isMiss } from '../../../../shared/errors/definitive-filesystem-absence'
import * as br from '../../../../shared/file-content/node-bounded-file-reader'
import * as ex from '../../../filesystem/exclusive-move-helper'
import { withFileTransactionLock as withLock } from '../../../filesystem/file-transaction-lock'
import { linkWithoutReplacing as linkNew } from '../../../filesystem/link-without-replacing'
import * as mk from '../claude-profile-marker'
import * as paths from '../claude-profile-paths'
import { ClaudeProfileSurfaceError as SurfErr } from '../claude-profile-report'
import * as flt from './claude-profile-legacy-filter'
import * as sch from './claude-profile-cleanup-schema'

export * from './claude-profile-cleanup-schema'
type Prof = paths.ClaudeProfileDescriptor
type TxIds = { parentDir: string; parentId: string; dir: string; dirId: string }
type TxSes = { held: () => boolean; move?: ex.ExclusiveMoveSession['move'] }
export type OwnedTxIdentity = TxIds & { session?: TxSes; retireDir?: string; retireDirId?: string }
type OpenOpts = { program?: string; spawn?: PipedProcessSpawner }
type VFn = (q: string) => Promise<boolean>
type PubOpts = { profile: Prof; cleanupVersion: number; expectedHomeIdentity?: string }
type RetOpts = OwnedTxIdentity & { txPath: string; txFileId: string }
const { isFile: isF, idOf, errCode } = mk
const req: typeof mk.req = mk.req
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const isReg = (s: BigIntStats) => isF(s) && s.nlink === 1n
const meta = (s: BigIntStats) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`
const absNull = (e: unknown) => (isMiss(e) ? null : Promise.reject(e))
const statNull = (p: string) => fsp.lstat(p, { bigint: true }).catch(absNull)
const [isWin, swallow] = [process.platform === 'win32', () => {}]
const noFlw = isWin ? 0 : (constants.O_NOFOLLOW ?? 0)
const READ_FLAGS = constants.O_RDONLY | (isWin ? 0 : (constants.O_NONBLOCK ?? 0) | noFlw)
const WX_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFlw
const markerQueues = new Map<string, Promise<void>>()
const isCanon = (p: string) => isAbsolute(p) && !p.includes('\0') && resolve(p) === p
const dirId = (d: string) => assertRealDir(d).catch(() => '')
export async function assertRealDir(dir: string): Promise<string> {
  const st = await fsp.lstat(dir, { bigint: true })
  req(mk.isDir(st), 'retained-conflict', 'Not a real directory')
  return idOf(st)
}
export async function verifyOwnedTxPaths(c: OwnedTxIdentity): Promise<boolean> {
  const { parentDir: pd, dir: d, parentId: pi, dirId: di } = c
  const ok = isCanon(pd) && isCanon(d) && d !== pd && dirname(d) === pd
  const all = ok ? [assertRealDir(pd), assertRealDir(d), fsp.realpath(pd), fsp.realpath(d)] : []
  const chk = ([p, x, rp, rd]: string[]) => p === pi && x === di && rp === pd && rd === d
  return ok ? Promise.all(all).then(chk, () => false) : false
}
const moveExclusive = async (from: string, to: string) =>
  (await linkNew(from, to)) && (await fsp.unlink(from).catch(absNull), true)
async function isolateUnlink(p: string, id: string, tx?: OwnedTxIdentity, v?: VFn) {
  const held = () => !tx?.session || tx.session.held()
  const [qp, qpId] = tx ? [tx.parentDir, tx.parentId] : [dirname(p), await dirId(dirname(p))]
  const okTx = async () => !tx || (held() && (await verifyOwnedTxPaths(tx)))
  const inTx = tx ? dirname(p) === tx.dir && basename(p) !== 'tx.lock' : Boolean(qpId)
  const pre = inTx && (await okTx()) ? await statNull(p).catch(() => 'err' as const) : 'err'
  if (pre === null || pre === 'err' || !isReg(pre) || idOf(pre) !== id) {
    return pre === null ? 'absent' : 'mismatch'
  }
  const mv = tx?.session?.move && tx.retireDir && tx.retireDirId ? tx.session.move : null
  const qDir = mv ? tx!.retireDir! : join(qp, `.retire-${randomBytes(6).toString('hex')}`)
  await (!mv && fsp.mkdir(qDir, { mode: 0o700 }))
  const [qDirId, q] = [mv ? tx!.retireDirId! : await assertRealDir(qDir), join(qDir, 'item')]
  const dOk = async () => (await dirId(qp)) === qpId && (await dirId(qDir)) === qDirId
  const fin = async <R>(r: R) => (await (!mv && fsp.rmdir(qDir).catch(swallow)), r)
  const r = mv && (await dOk()) ? await mv(p, q) : null
  if (mv && !r?.ok) {
    return r?.code === 'ENOENT' ? 'absent' : 'mismatch'
  }
  if (!mv) {
    const lnk = await linkNew(p, q).catch((e) => (isMiss(e) ? null : false))
    if (lnk !== true) {
      return fin(lnk === null ? 'absent' : 'mismatch')
    }
    const [d1, q1, p1, tx1] = await Promise.all([dOk(), statNull(q), statNull(p), okTx()])
    const same = isF(q1) && isF(p1) && idOf(q1) === id && idOf(p1) === id && q1.nlink === 2n
    if (!d1 || !tx1 || !same || !(await fsp.unlink(p).then(() => true, isMiss))) {
      const dup = d1 && isF(q1) && isF(p1) && idOf(q1) === idOf(p1) && q1.nlink >= 2n
      await (dup && fsp.unlink(q).catch(swallow))
      return fin('mismatch')
    }
  }
  const [d2, q2] = await Promise.all([dOk(), statNull(q).catch(() => null)])
  const ok = held() && d2 && isF(q2) && q2.nlink === 1n && idOf(q2) === id && (!v || (await v(q)))
  await (ok ? fsp.unlink(q) : (mv ? mv(q, p) : moveExclusive(q, p)).catch(swallow))
  return fin(ok ? 'unlinked' : 'mismatch')
}
export const unlinkVerifiedOwnedFile = (c: OwnedTxIdentity, p: string, id: string) =>
  isolateUnlink(p, id, c)
/** Non-replacing quarantine + (dev,ino)/lock retirement for tx.json; never unlinks tx.lock. */
export async function retireCompletedCleanupTx(o: RetOpts) {
  const ok = o.txPath === join(o.dir, 'tx.json')
  const r = ok ? await isolateUnlink(o.txPath, o.txFileId, o) : 'mismatch'
  return ({ unlinked: 'retired', absent: 'absent', mismatch: 'refused' } as const)[r]
}
export async function openCleanupSession(home: string, opts?: OpenOpts) {
  const [parentDir, dir] = [dirname(home), join(dirname(home), '.cleanup-tx')]
  const [lockPath, retireDir] = [join(dir, 'tx.lock'), join(parentDir, '.cleanup-retire')]
  const okE = (e: unknown) => (errCode(e) === 'EEXIST' ? undefined : Promise.reject(e))
  try {
    const [parentId, homeId] = await Promise.all([assertRealDir(parentDir), assertRealDir(home)])
    await Promise.all([dir, retireDir].map((d) => fsp.mkdir(d, { mode: 0o700 }).catch(okE)))
    const [dirIdV, retireDirId] = await Promise.all([assertRealDir(dir), assertRealDir(retireDir)])
    await (!isWin && Promise.all([fsp.chmod(dir, 0o700), fsp.chmod(retireDir, 0o700)]))
    await fsp.open(lockPath, 'wx', 0o600).then((fh) => fh.close(), okE)
    const lSt = await fsp.lstat(lockPath, { bigint: true })
    req(isReg(lSt), 'retained-conflict', 'Unsafe lock file')
    const [txPath, rp] = [join(dir, 'tx.json'), join(retireDir, 'item')]
    const slots = [...sch.SURFACES.flatMap((s) => [...sch.slotsFor(home, dir, s)]), txPath, rp]
    const session = await ex.openExclusiveMoveSession({ lockPath, paths: slots, ...opts })
    const ctx = { parentDir, parentId, dir, dirId: dirIdV, retireDir, retireDirId }
    return { ...ctx, homeId, lockPath, lockId: idOf(lSt), txPath, session }
  } catch (e) {
    const k = e instanceof ex.ExclusiveMoveSessionError ? e.kind : ''
    const c = k === 'busy' ? 'locked' : k === 'unsupported' ? 'cross-filesystem' : 'failed'
    throw e instanceof SurfErr ? e : mk.err(c, e instanceof Error ? e.message : String(e))
  }
}
export async function readVerifiedFile(p: string, max = sch.CLEANUP_MAX_BYTES) {
  const [limit, name] = [Math.min(Math.max(0, max), sch.CLEANUP_MAX_BYTES), basename(p)]
  await assertRealDir(dirname(p))
  let fh: fsp.FileHandle | undefined
  try {
    const st = await statNull(p)
    if (!st) {
      return { snap: 'absent' as const }
    }
    const baseOk = await fsp.realpath(p).then((r) => basename(r) === name)
    req(isReg(st) && baseOk, 'retained-conflict', `Unsafe: ${name}`)
    fh = await fsp.open(p, READ_FLAGS)
    const fSt = await fh.stat({ bigint: true })
    req(isReg(fSt) && idOf(fSt) === idOf(st), 'retained-conflict', `Unsafe: ${name}`)
    const { buffer } = await br.readNodeFileHandleWithinLimit(fh, limit, { regularFileOnly: true })
    const after = await fsp.lstat(p, { bigint: true })
    const ok = isReg(after) && meta(after) === meta(st) && BigInt(buffer.length) === st.size
    req(ok, 'locked', name)
    return { raw: buffer, fileId: idOf(st), snap: `${idOf(st)}:${buffer.length}:${sha(buffer)}` }
  } catch (e) {
    const bad = e instanceof br.NodeFileNotRegularError || /^(ELOOP|ENOTDIR)$/.test(errCode(e))
    const msg = e instanceof br.NodeFileReadTooLargeError ? e.message : `Read: ${name}`
    throw e instanceof SurfErr ? e : mk.err(bad ? 'retained-conflict' : 'unreadable', msg)
  } finally {
    await fh?.close()
  }
}
export async function verifySlot(p: string, exp: string) {
  if (!sch.isPresent(exp)) {
    return exp === 'absent' && (await statNull(p).catch(() => 1)) === null ? 'match' : 'mismatch'
  }
  const chk = (r: { snap: string }) =>
    r.snap === 'absent' ? 'absent' : r.snap === exp ? 'match' : 'mismatch'
  return readVerifiedFile(p, Number(exp.split(':')[2])).then(chk, () => 'mismatch')
}
export async function assertNoSourceAlias(src: string, snap: string): Promise<void> {
  const st = sch.isPresent(snap) ? await fsp.stat(src, { bigint: true }).catch(() => null) : null
  req(!st || !snap.startsWith(`${idOf(st)}:`), 'retained-conflict', 'Source/target alias')
}
const unlinkOwnTemp = (p: string, expId: string) => isolateUnlink(p, expId).catch(swallow)
export async function writeExclusiveFile(p: string, data: Buffer) {
  req(data.length <= sch.CLEANUP_MAX_BYTES, 'unreadable', 'Staged settings exceed limit')
  const fh = await fsp.open(p, WX_FLAGS, 0o600)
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
async function stageSlot<T>(base: string, data: Buffer, fn: (t: string, id: string) => Promise<T>) {
  const tmp = `${base}.stage`
  const retry = async (e: unknown) => {
    if (errCode(e) === 'EEXIST') {
      const fh = await fsp.open(tmp, READ_FLAGS).catch(absNull)
      const st = fh && (await fh.stat({ bigint: true }).finally(() => fh.close().catch(swallow)))
      const z = (q: string) => statNull(q).then((s) => s?.size === 0n)
      const empty = !st || (isReg(st) && st.size === 0n)
      const ok = !st || (empty && (await isolateUnlink(tmp, idOf(st), undefined, z)) !== 'mismatch')
      if (ok) {
        return writeExclusiveFile(tmp, data)
      }
    }
    throw e
  }
  const { fileId } = await writeExclusiveFile(tmp, data).catch(retry)
  try {
    await (!isWin && fsp.chmod(tmp, 0o600))
    return await fn(tmp, fileId)
  } finally {
    await unlinkOwnTemp(tmp, fileId)
  }
}
export async function writePrivateJsonAtomic(c: OwnedTxIdentity, p: string, val: unknown) {
  const ok = async () =>
    req(dirname(p) === c.dir && (await verifyOwnedTxPaths(c)), 'retained-conflict', 'Tx dir')
  await ok()
  const body = Buffer.from(`${JSON.stringify(val)}\n`, 'utf8')
  return stageSlot(p, body, async (t, id) => (await ok(), await fsp.rename(t, p), id))
}
const slotEq = (exp: string) => (q: string) => verifySlot(q, exp).then((r) => r === 'match')
const verDone = (v: number | null | undefined, w: number) =>
  (v ?? 0) < w ? null : v === w ? ('unchanged' as const) : ('preserved-higher' as const)
/** Serialized, downgrade-safe async marker publication that never overwrites a higher version. */
export async function publishClaudeProfileMarker(opts: PubOpts) {
  const { profile: prof, cleanupVersion: cv, expectedHomeIdentity: exp } = opts
  req(mk.isValidCleanupVersion(cv), 'invalid-profile', 'Cleanup version invalid')
  const check = async () => {
    await assertRealDir(dirname(prof.home))
    req(!exp || (await assertRealDir(prof.home)) === exp, 'retained-conflict', 'Home changed')
  }
  await check()
  const mPath = paths.claudeProfileMarkerPath(prof)
  const heldPath = `${mPath}.held`
  const body = Buffer.from(`${mk.formatProfileMarkerRecord(prof, cv)}\n`, 'utf8')
  const readVer = async (p: string) => {
    const cur = await readVerifiedFile(p, 64 * 1024)
    const obj = cur.raw ? flt.parseStrictProfileJson(cur.raw) : null
    return { cur, live: obj ? mk.validateProfileMarkerObject(obj, prof) : null }
  }
  const recover = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) {
      const [hs, ms] = await Promise.all([statNull(heldPath), statNull(mPath)])
      if (!hs) {
        return
      }
      req(isF(hs), 'retained-conflict', 'Unsafe held marker')
      if (isF(ms) && idOf(ms) === idOf(hs) && hs.nlink >= 2n) {
        return void (await fsp.unlink(heldPath))
      }
      const [h, { cur, live }] = await Promise.all([readVer(heldPath), readVer(mPath)])
      if (!h.live || (cur.raw && (live?.cleanupVersion ?? 0) >= (h.live.cleanupVersion ?? 0))) {
        return void (h.cur.fileId && (await unlinkOwnTemp(heldPath, h.cur.fileId)))
      }
      const drop = () => isolateUnlink(mPath, cur.fileId!, undefined, slotEq(cur.snap))
      await (!cur.raw ? linkNew(heldPath, mPath) : drop())
    }
    throw mk.err('retained-conflict', 'Claude profile marker kept changing')
  }
  const mvErr = (e: unknown) => (isMiss(e) ? false : Promise.reject(e))
  const swap = async (src: string) => {
    for (let i = 0; i < 4; i++) {
      await check()
      await recover()
      const { cur, live } = await readVer(mPath)
      const done = verDone(live?.cleanupVersion, cv)
      if (done || (!cur.raw && (await moveExclusive(src, mPath)))) {
        return done ?? ('written' as const)
      }
      if (cur.raw) {
        req(await linkNew(src, `${src}.p`), 'retained-conflict', 'Probe occupied')
        await fsp.unlink(`${src}.p`).catch(swallow)
        if (await moveExclusive(mPath, heldPath).catch(mvErr)) {
          let pubErr: unknown
          const okSlot = (await verifySlot(heldPath, cur.snap)) === 'match'
          if (okSlot && (await moveExclusive(src, mPath).catch((e) => ((pubErr = e), false)))) {
            return (await unlinkOwnTemp(heldPath, cur.fileId!), 'written' as const)
          }
          await recover()
          if (pubErr) {
            throw pubErr
          }
        }
      }
    }
    throw mk.err('retained-conflict', 'Claude profile marker kept changing')
  }
  const run = () =>
    withLock(mPath, async () => {
      await check()
      await recover()
      const { live } = await readVer(mPath)
      return verDone(live?.cleanupVersion, cv) ?? stageSlot(mPath, body, swap)
    })
  return runKeyed(markerQueues, isWin ? resolve(mPath).toLowerCase() : resolve(mPath), run)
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
export async function retireHold(ctx: OwnedTxIdentity, hold: string, exp: string) {
  const [dev, ino] = exp.split(':')
  const m = { unlinked: 'retired', absent: 'absent', mismatch: 'conflict' } as const
  const eq = slotEq(exp)
  return sch.isPresent(exp) ? m[await isolateUnlink(hold, `${dev}:${ino}`, ctx, eq)] : 'absent'
}
