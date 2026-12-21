import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { runKeyedSerializedOperation as runKeyed } from '../../../../shared/concurrency/keyed-serialized-operations'
import { isDefinitiveAbsence as isMiss } from '../../../../shared/errors/definitive-filesystem-absence'
import * as br from '../../../../shared/file-content/node-bounded-file-reader'
import * as ex from '../../../filesystem/exclusive-move-helper'
import * as mk from '../claude-profile-marker'
import * as paths from '../claude-profile-paths'
import { ClaudeProfileSurfaceError as SurfErr } from '../claude-profile-report'
import * as flt from './claude-profile-legacy-filter'
import * as sch from './claude-profile-cleanup-schema'
export * from './claude-profile-cleanup-schema'
type St = BigIntStats | null
type TxSes = { held: () => boolean; move?: ex.ExclusiveMoveSession['move'] }
type Ret = { retireDir?: string; retireDirId?: string; session?: TxSes }
type MvCtx = Ret & { parentDir: string; parentId: string }
export type OwnedTxIdentity = MvCtx & { dir: string; dirId: string }
type TxId = OwnedTxIdentity
type OpenOpts = { program?: string; spawn?: PipedProcessSpawner }
type PubBase = Ret & { profile: paths.ClaudeProfileDescriptor; openMove?: OpenOpts }
type PubOpts = PubBase & { cleanupVersion: number; expectedHomeIdentity?: string }
type VFn = (q: string) => Promise<boolean>
type StageFn<T> = (t: string, id: string, snap: string) => Promise<T>
const { isFile: isF, idOf, errCode, validateProfileMarkerObject: valMk } = mk
const req: typeof mk.req = mk.req
const isAlias = (s: St, m: St) => isF(s) && isF(m) && idOf(s) === idOf(m) && s.nlink >= 2n
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const [RC, isReg] = ['retained-conflict' as const, (s: BigIntStats) => isF(s) && s.nlink === 1n]
const meta = (s: BigIntStats) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`
const [lstat, swallow, nil] = [(p: string) => fsp.lstat(p, { bigint: true }), () => {}, () => null]
const absNull = (e: unknown) => (isMiss(e) ? null : Promise.reject(e))
const [isWin, statNull] = [process.platform === 'win32', (p: string) => lstat(p).catch(absNull)]
const [noFlw, mQueues] = [isWin ? 0 : (constants.O_NOFOLLOW ?? 0), new Map<string, Promise<void>>()]
const READ_FLAGS = constants.O_RDONLY | (isWin ? 0 : (constants.O_NONBLOCK ?? 0) | noFlw)
const WX_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFlw
const isCanon = (p: string) => isAbsolute(p) && !p.includes('\0') && resolve(p) === p
const [dirId, F] = [(d: string) => assertRealDir(d).catch(() => ''), (): false => false]
const isTx = (c?: MvCtx): c is OwnedTxIdentity => Boolean(c && 'dir' in c)
const exCode = (k: string): SurfErr['code'] =>
  k === 'busy' ? 'locked' : /unsupported|missing/.test(k) ? 'cross-filesystem' : 'retained-conflict'
const mv = async (s: TxSes, a: string, b: string, enoent = true) => {
  const r = (req(s.held(), 'locked', 'Move session not held'), await s.move!(a, b))
  const ok = r.ok || r.kind === 'occupied' || (enoent && r.code === 'ENOENT')
  return (req(ok, r.ok ? 'failed' : exCode(r.kind), r.ok ? '' : `Move (${r.code})`), r.ok)
}
export const assertRealDir = (dir: string) =>
  lstat(dir).then((s) => (req(mk.isDir(s), 'retained-conflict', 'Not a real directory'), idOf(s)))
export async function verifyOwnedTxPaths({ parentDir: p, dir: d, parentId: a, dirId: b }: TxId) {
  const ok = isCanon(p) && isCanon(d) && d !== p && dirname(d) === p
  const all = ok ? [assertRealDir(p), assertRealDir(d), fsp.realpath(p), fsp.realpath(d)] : []
  return ok && Promise.all(all).then(([i, j, r, q]) => i === a && j === b && r === p && q === d, F)
}
async function isoUnlink(p: string, id: string, c?: MvCtx, v?: VFn, alias = false) {
  const [s, rd, rid] = [c?.session, c?.retireDir, c?.retireDirId]
  const okTx = async () => Boolean(s?.held()) && (!isTx(c) || (await verifyOwnedTxPaths(c)))
  const okP = !isTx(c) || (dirname(p) === c.dir && basename(p) !== 'tx.lock')
  const pre = s?.move && rd && rid && okP && (await okTx()) ? await statNull(p).catch(F) : false
  const okSt = (st: St) => isF(st) && idOf(st) === id && (alias ? st.nlink >= 2n : st.nlink === 1n)
  if (!pre || !okSt(pre)) {
    return pre === null ? ('absent' as const) : ('mismatch' as const)
  }
  const q = join(rd!, 'item')
  const dOk = async () => (await dirId(c!.parentDir)) === c!.parentId && (await dirId(rd!)) === rid
  const r = (await dOk()) && (await okTx()) ? await s!.move!(p, q).catch(nil) : null
  if (!r?.ok) {
    return r?.code === 'ENOENT' ? ('absent' as const) : ('mismatch' as const)
  }
  const [d2, q2] = await Promise.all([dOk(), statNull(q).catch(nil)])
  const ok = s!.held() && d2 && okSt(q2) && (!v || (await v(q)))
  await (ok ? fsp.unlink(q) : s!.move!(q, p).catch(swallow))
  return ok ? ('unlinked' as const) : ('mismatch' as const)
}
export const unlinkVerifiedOwnedFile = (c: TxId, p: string, id: string) => isoUnlink(p, id, c)
export const retireCompletedCleanupTx = async (o: TxId & { txPath: string; txFileId: string }) =>
  ({ unlinked: 'retired', absent: 'absent', mismatch: 'refused' } as const)[
    o.txPath === join(o.dir, 'tx.json') ? await isoUnlink(o.txPath, o.txFileId, o) : 'mismatch'
  ]
async function initMove(dirs: string[], lp: string, list: string[], opts?: OpenOpts) {
  const okE = (e: unknown) => (errCode(e) === 'EEXIST' ? undefined : Promise.reject(e))
  try {
    await Promise.all(dirs.map((d) => fsp.mkdir(d, { mode: 0o700 }).catch(okE)))
    const ids = await Promise.all(dirs.map(assertRealDir))
    await (!isWin && Promise.all(dirs.map((d) => fsp.chmod(d, 0o700))))
    const lSt = (await fsp.open(lp, 'wx', 0o600).then((f) => f.close(), okE), await lstat(lp))
    req(isReg(lSt), 'retained-conflict', 'Unsafe lock file')
    const session = await ex.openExclusiveMoveSession({ lockPath: lp, paths: list, ...opts })
    return { ids, lockId: idOf(lSt), session }
  } catch (e) {
    const c = exCode(e instanceof ex.ExclusiveMoveSessionError ? e.kind : '')
    throw e instanceof SurfErr ? e : mk.err(c, e instanceof Error ? e.message : String(e))
  }
}
export async function openCleanupSession(home: string, opts?: OpenOpts) {
  const [parentDir, dir] = [dirname(home), join(dirname(home), '.cleanup-tx')]
  const [lockPath, retireDir] = [join(dir, 'tx.lock'), join(parentDir, '.cleanup-retire')]
  const [parentId, homeId] = await Promise.all([assertRealDir(parentDir), assertRealDir(home)])
  const [m, txPath] = [join(parentDir, 'profile.json'), join(dir, 'tx.json')]
  const exS = [m, `${m}.held`, `${m}.stage`, txPath, `${txPath}.stage`, join(retireDir, 'item')]
  const slots = [...sch.SURFACES.flatMap((s) => [...sch.slotsFor(home, dir, s)]), ...exS]
  const { ids, lockId, session } = await initMove([dir, retireDir], lockPath, slots, opts)
  const ctx = { parentDir, parentId, dir, dirId: ids[0], retireDir, retireDirId: ids[1] }
  return { ...ctx, homeId, lockPath, lockId, txPath, session }
}
export async function readVerifiedFile(p: string, max = sch.CLEANUP_MAX_BYTES) {
  const [lim, nm] = [Math.min(Math.max(0, max), sch.CLEANUP_MAX_BYTES), basename(p)]
  let fh: fsp.FileHandle | undefined
  try {
    const st = (await assertRealDir(dirname(p)), await statNull(p))
    if (!st) {
      return { snap: 'absent' as const }
    }
    req(isReg(st) && basename(await fsp.realpath(p)) === nm, 'retained-conflict', `Unsafe: ${nm}`)
    const fSt = await (fh = await fsp.open(p, READ_FLAGS)).stat({ bigint: true })
    req(isReg(fSt) && idOf(fSt) === idOf(st), 'retained-conflict', `Unsafe: ${nm}`)
    const raw = (await br.readNodeFileHandleWithinLimit(fh, lim, { regularFileOnly: true })).buffer
    const a = await lstat(p)
    req(isReg(a) && meta(a) === meta(st) && BigInt(raw.length) === st.size, 'locked', nm)
    return { raw, fileId: idOf(st), snap: `${idOf(st)}:${raw.length}:${sha(raw)}` }
  } catch (e) {
    const bad = e instanceof br.NodeFileNotRegularError || /^(ELOOP|ENOTDIR)$/.test(errCode(e))
    const msg = e instanceof br.NodeFileReadTooLargeError ? e.message : `Read: ${nm}`
    throw e instanceof SurfErr ? e : mk.err(bad ? 'retained-conflict' : 'unreadable', msg)
  } finally {
    await fh?.close()
  }
}
export async function verifySlot(p: string, exp: string) {
  if (!sch.isPresent(exp)) {
    return exp === 'absent' && (await statNull(p).catch(() => 1)) === null ? 'match' : 'mismatch'
  }
  const r = await readVerifiedFile(p, Number(exp.split(':')[2])).catch(() => null)
  return !r ? 'mismatch' : r.snap === 'absent' ? 'absent' : r.snap === exp ? 'match' : 'mismatch'
}
export async function assertNoSourceAlias(src: string, snap: string): Promise<void> {
  const st = sch.isPresent(snap) ? await fsp.stat(src, { bigint: true }).catch(() => null) : null
  req(!st || !snap.startsWith(`${idOf(st)}:`), 'retained-conflict', 'Source/target alias')
}
const unlinkOwn = (p: string, id: string, c?: MvCtx) => isoUnlink(p, id, c).catch(swallow)
export async function writeExclusiveFile(p: string, data: Buffer, c?: MvCtx) {
  req(data.length <= sch.CLEANUP_MAX_BYTES, 'unreadable', 'Staged settings exceed limit')
  let [fh, id]: [fsp.FileHandle, string?] = [await fsp.open(p, WX_FLAGS, 0o600)]
  try {
    id = idOf(await fh.stat({ bigint: true }))
    await (await fh.writeFile(data), await fh.sync(), fh.close())
    return { fileId: id, snap: `${id}:${data.length}:${sha(data)}` }
  } catch (e) {
    await (await fh.close().catch(swallow), id && unlinkOwn(p, id, c))
    throw e
  }
}
async function stageSlot<T>(b: string, d: Buffer, fn: StageFn<T>, c?: MvCtx) {
  const [tmp, z] = [`${b}.stage`, (q: string) => statNull(q).then((s) => s?.size === 0n)]
  const retry = async (e: unknown) => {
    if (errCode(e) === 'EEXIST') {
      const fh = await fsp.open(tmp, READ_FLAGS).catch(absNull)
      const st = fh && (await fh.stat({ bigint: true }).finally(() => fh.close().catch(swallow)))
      const rm0 = () => isoUnlink(tmp, idOf(st!), c, z).then((r) => r !== 'mismatch')
      if (!st || (isReg(st) && st.size === 0n && (await rm0()))) {
        return writeExclusiveFile(tmp, d, c)
      }
    }
    throw e
  }
  const { fileId, snap } = await writeExclusiveFile(tmp, d, c).catch(retry)
  const go = async () => (!isWin && (await fsp.chmod(tmp, 0o600)), fn(tmp, fileId, snap))
  return go().finally(() => isoUnlink(tmp, fileId, c, slotEq(snap)).catch(swallow))
}
export async function writePrivateJsonAtomic(c: TxId, p: string, val: unknown) {
  const ok = () => verifyOwnedTxPaths(c).then((v) => req(dirname(p) === c.dir && v, RC, 'Tx'))
  const body = (await ok(), Buffer.from(`${JSON.stringify(val)}\n`, 'utf8'))
  return stageSlot(p, body, async (t, id) => (await ok(), await fsp.rename(t, p), id), c)
}
const slotEq = (exp: string) => (q: string) => verifySlot(q, exp).then((r) => r === 'match')
const verDone = (v: number | null | undefined, w: number) =>
  (v ?? 0) < w ? null : v === w ? ('unchanged' as const) : ('preserved-higher' as const)
export async function publishClaudeProfileMarker(opts: PubOpts) {
  const { profile: prof, cleanupVersion: cv, expectedHomeIdentity: exp } = opts
  req(mk.isValidCleanupVersion(cv), 'invalid-profile', 'Cleanup version invalid')
  const [mp, pd, hm] = [paths.claudeProfileMarkerPath(prof), dirname(prof.home), prof.home]
  const [hp, sp, rd64] = [`${mp}.held`, `${mp}.stage`, (p: string) => readVerifiedFile(p, 65536)]
  const check = async () => {
    const [pid, hid] = [await assertRealDir(pd), exp ? await assertRealDir(hm) : exp]
    return (req(!exp || hid === exp, RC, 'Home changed'), pid)
  }
  const body = (await check(), Buffer.from(`${mk.formatProfileMarkerRecord(prof, cv)}\n`, 'utf8'))
  const mkOf = (b: Buffer) => valMk(flt.parseStrictProfileJson(b), prof)
  const mkTry = (b?: Buffer) => (b ? Promise.resolve(b).then(mkOf).catch(nil) : null)
  const readVer = (p: string) => rd64(p).then((c) => ({ cur: c, live: c.raw ? mkOf(c.raw) : null }))
  const readTry = (p: string) => rd64(p).then(async (c) => ({ c, l: await mkTry(c.raw) }), nil)
  const verOf = () => readVer(mp).then((r) => verDone(r.live?.cleanupVersion, cv))
  const recover = async (mc: MvCtx): Promise<void> => {
    for (let i = 0; ; i++) {
      req(i < 6, RC, 'Claude profile marker kept changing')
      const [hs, ss, ms] = await Promise.all([hp, sp, mp].map(statNull))
      if (isAlias(ss, ms) || isAlias(hs, ms)) {
        const [ap, id] = [isAlias(ss, ms) ? sp : hp, idOf(ms!)]
        const eq = () => statNull(mp).then((s) => isF(s) && idOf(s) === id)
        req((await isoUnlink(ap, id, mc, eq, true)) !== 'mismatch', RC, 'Alias')
      } else if (!hs) {
        return
      } else {
        req(isF(hs), RC, 'Unsafe held marker')
        const [{ cur: hc, live: hl }, { cur, live }] = await Promise.all([readVer(hp), readVer(mp)])
        if (!hl || (cur.raw && (live?.cleanupVersion ?? 0) >= (hl.cleanupVersion ?? 0))) {
          const r = hc.raw ? await isoUnlink(hp, hc.fileId, mc, slotEq(hc.snap)) : 'absent'
          return req(r !== 'mismatch', RC, 'Failed to retire held marker')
        }
        const [s, low] = [mc.session!, Boolean(cur.raw)]
        const ok = low && (req(await mv(s, mp, sp, false), RC, 'Stage'), await slotEq(cur.snap)(sp))
        await (low ? !ok && mv(s, sp, mp).catch(F) : mv(s, hp, mp))
      }
    }
  }
  const swap = (mc: MvCtx) => async (src: string, _: string, sSnap: string) => {
    const [s, onErr] = [mc.session!, async (e: unknown) => (await recover(mc), Promise.reject(e))]
    const outOf = (g?: Awaited<ReturnType<typeof readTry>>) =>
      g?.c.snap === sSnap ? ('written' as const) : verDone(g?.l?.cleanupVersion, cv)
    const put = async (hId?: string) => {
      if (!(await mv(s, src, mp, false).catch(onErr))) {
        return null
      }
      for (let k = 0, kId = '', kSnap = ''; k < 3; k++) {
        const [st, g] = [await statNull(mp).catch(nil), await readTry(mp)]
        const out = outOf(g)
        if (out) {
          return (await (hId && (out === 'written' ? unlinkOwn(hp, hId, mc) : recover(mc))), out)
        }
        const kp = kId && st && idOf(st) === kId && (!kSnap || g?.c.snap === kSnap)
        const [id, sn] = k < 2 && !kp ? [g ? g.c.fileId : st && idOf(st), g?.c.raw && g.c.snap] : []
        const ok = Boolean(id) && (await mv(s, mp, src).catch(F))
        const [mSt, m] = ok ? await Promise.all([statNull(src).catch(nil), readTry(src)]) : []
        const [mOut, mId] = [outOf(m), mSt ? idOf(mSt) : '']
        const go = k ? mOut && mOut !== 'written' : mOut || mId !== id || (sn && m?.c.snap !== sn)
        if (!ok || !go || !(await mv(s, src, mp).catch(F))) {
          break
        }
        ;[kId, kSnap] = mOut ? ['', ''] : [mId, m?.c.raw ? m.c.snap : '']
      }
      return (await (hId && recover(mc)), req(false, RC, 'Staged marker changed'), null)
    }
    for (let i = 0; ; i++) {
      req(i < 4, RC, 'Claude profile marker kept changing')
      const { cur, live } = (await check().then(() => recover(mc)), await readVer(mp))
      let res = verDone(live?.cleanupVersion, cv) ?? (!cur.raw ? await put() : null)
      if (!res && cur.raw && (await mv(s, mp, hp))) {
        res = (await slotEq(cur.snap)(hp)) ? await put(cur.fileId!) : (await mv(s, hp, mp), null)
      }
      if (res) {
        return res
      }
    }
  }
  return runKeyed(mQueues, isWin ? resolve(mp).toLowerCase() : resolve(mp), () =>
    mk.withMarkerLockAsync(mp, async () => {
      const parentId = await check()
      const [hs0, ss0, ms0] = await Promise.all([hp, sp, mp].map(statNull))
      const fast = !hs0 && !isAlias(ss0, ms0) ? await verOf() : null
      if (fast) {
        return fast
      }
      const [s, rd] = [opts.session, opts.retireDir ?? join(pd, '.marker-retire')]
      const ps = [mp, hp, sp, join(rd, 'item')]
      const o = s ? null : await initMove([rd], join(rd, 'move.lock'), ps, opts.openMove)
      const [rid, session] = [o ? o.ids[0] : (opts.retireDirId ?? ''), o?.session ?? s]
      const ok = !s || (req(s.held(), 'locked', 'Move'), Boolean(s.move && opts.retireDir && rid))
      req(ok && (!s || (await assertRealDir(rd)) === rid), RC, 'Move session')
      const mc: MvCtx = { parentDir: pd, parentId, retireDir: rd, retireDirId: rid, session }
      const pub = async () => (await verOf()) ?? stageSlot(mp, body, swap(mc), mc)
      return recover(mc).then(pub).finally(o?.session.close)
    })
  )
}
export async function inspectOldDraft(home: string, s: flt.LegacySurface) {
  const b = join(dirname(home), `${s}.provider-cleanup-v1`)
  const st = (await statNull(`${b}.pending`).catch(() => 1)) ? 1 : await statNull(b).catch(() => 1)
  return typeof st === 'number' ? 'pending' : !st ? 'none' : isReg(st) ? 'done' : 'pending'
}
export const restoreHold = (s: ex.ExclusiveMoveSession, hold: string, target: string) =>
  statNull(hold).then((st) => !st || (isReg(st) && s.move(hold, target).then((r) => r.ok)), F)
export const retireHold = async (c: TxId, h: string, e: string) =>
  ({ unlinked: 'retired', absent: 'absent', mismatch: 'conflict' } as const)[
    sch.isPresent(e) ? await isoUnlink(h, e.split(':', 2).join(':'), c, slotEq(e)) : 'absent'
  ]
