import { createHash, randomBytes } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import * as br from '../../../../shared/file-content/node-bounded-file-reader'
import * as ex from '../../../filesystem/exclusive-move-helper'
import * as paths from '../claude-profile-paths'
import { ClaudeProfileSurfaceError, type ClaudeProfileWarningCode } from '../claude-profile-report'
import * as flt from './claude-profile-legacy-filter'

export const CLEANUP_MAX_BYTES = 4 * 1024 * 1024
export const SURFACES: readonly flt.LegacySurface[] = ['settings.json', 'settings.local.json']
export type SurfaceBaseline = { target: string; sync: string }
export type OwnedTxIdentity = { parentDir: string; parentId: string; dir: string; dirId: string }
export type ValidationDecision = 'pending' | 'validated' | 'rejected'
export type ActiveOp = {
  surface: flt.LegacySurface
  kind: 'replace' | 'delete' | 'sync-only'
  step: 'target' | 'sync'
  stage: 'armed' | 'disarming' | 'committed'
  expectedTarget: string
  expectedSync: string
  stageSnap?: string
  validationDecision?: ValidationDecision
  nextSync: Record<string, unknown>
}
export type TxRecord = {
  version: 1
  txId: string
  homeIdentity: string
  status: 'active' | 'done'
  baseline: Record<flt.LegacySurface, SurfaceBaseline>
  surfaces: Record<flt.LegacySurface, 'pending' | 'done' | 'conflict'>
  op: ActiveOp | null
}

const PRESENT_RE = /^\d+:\d+:\d+:[0-9a-f]{64}$/
const KNOWN_RE = /^(absent|\d+:\d+:\d+:[0-9a-f]{64})$/
const SNAP_RE = /^(absent|unestablished|\d+:\d+:\d+:[0-9a-f]{64})$/
const TX_KEYS = new Set('version txId homeIdentity status baseline surfaces op'.split(' '))
const BASE_KEYS = new Set(['target', 'sync'])
const OP_KEYS = new Set(
  'surface kind step stage expectedTarget expectedSync stageSnap validationDecision nextSync'.split(
    ' '
  )
)
const SURF_SET = new Set<string>(SURFACES)
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const isReg = (s: BigIntStats) => s.isFile() && !s.isSymbolicLink() && s.nlink === 1n
const idOf = (s: BigIntStats) => `${s.dev}:${s.ino}`
const meta = (s: BigIntStats) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const hasKeys = (o: Record<string, unknown>, s: ReadonlySet<string>) =>
  Object.keys(o).every((k) => s.has(k))
const isStr = (v: unknown, re: RegExp): v is string => typeof v === 'string' && re.test(v)
const absentNull = (e: unknown) => (isDefinitiveAbsence(e) ? null : Promise.reject(e))
const statNull = (p: string) => fsp.lstat(p, { bigint: true }).catch(absentNull)
const errCode = (e: unknown) => (isObj(e) && 'code' in e ? String(e.code) : '')
const isWin = process.platform === 'win32'
const noFollow = (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0)
const READ_FLAGS = constants.O_RDONLY | (isWin ? 0 : noFollow)
const HOLD_MAP = { unlinked: 'retired', absent: 'absent', mismatch: 'conflict' } as const

export const createTxId = (): string => randomBytes(16).toString('hex')
export const isPresent = (s: string) => PRESENT_RE.test(s)
export const surfErr = (c: ClaudeProfileWarningCode, m: string) =>
  new ClaudeProfileSurfaceError(c, m)
export const snapsEqual = (a: string, b: string) => a !== 'unestablished' && a === b
function must(ok: boolean, c: ClaudeProfileWarningCode, m: string): asserts ok {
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
    : Promise.all([assertRealDir(c.parentDir), assertRealDir(c.dir), fsp.readdir(c.parentDir)])
        .then(([p, d, l]) => p === c.parentId && d === c.dirId && l.includes(basename(c.dir)))
        .catch(() => false)

export async function unlinkVerifiedOwnedFile(c: OwnedTxIdentity, p: string, expId: string) {
  const okDir = dirname(p) === c.dir && basename(p) !== 'tx.lock' && (await verifyOwnedTxPaths(c))
  const st = okDir ? await statNull(p).catch(() => 'err' as const) : 'err'
  if (st === null) {
    return 'absent' as const
  }
  const ok = st !== 'err' && isReg(st) && idOf(st) === expId && (await verifyOwnedTxPaths(c))
  return ok ? (await fsp.unlink(p), 'unlinked' as const) : ('mismatch' as const)
}

/** Identity-bound retirement of completed tx metadata; never unlinks `tx.lock` or swapped paths. */
export async function retireCompletedCleanupTx(
  o: OwnedTxIdentity & { txPath: string; txFileId: string }
): Promise<'retired' | 'absent' | 'refused'> {
  const ok = o.txPath === join(o.dir, 'tx.json')
  const r = ok ? await unlinkVerifiedOwnedFile(o, o.txPath, o.txFileId) : 'mismatch'
  return r === 'unlinked' ? 'retired' : r === 'absent' ? 'absent' : 'refused'
}

export async function openCleanupSession(
  home: string,
  opts?: { program?: string; spawn?: PipedProcessSpawner }
) {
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
    if (e instanceof ClaudeProfileSurfaceError) {
      throw e
    }
    const k = e instanceof ex.ExclusiveMoveSessionError ? e.kind : ''
    const c = k === 'busy' ? 'locked' : k === 'unsupported' ? 'cross-filesystem' : 'failed'
    throw surfErr(c, e instanceof Error ? e.message : String(e))
  }
}

export async function readVerifiedFile(p: string, max = CLEANUP_MAX_BYTES) {
  await assertRealDir(dirname(p))
  const name = basename(p)
  let fh: fsp.FileHandle | undefined
  try {
    const st = await statNull(p)
    if (!st) {
      return { snap: 'absent' as const }
    }
    const listed = (await fsp.readdir(dirname(p))).includes(name)
    must(isReg(st) && listed, 'retained-conflict', `Unsafe: ${name}`)
    fh = await fsp.open(p, READ_FLAGS)
    const fSt = await fh.stat({ bigint: true })
    must(isReg(fSt) && idOf(fSt) === idOf(st), 'retained-conflict', `Unsafe: ${name}`)
    const { buffer } = await br.readNodeFileHandleWithinLimit(fh, max, { regularFileOnly: true })
    const after = await fsp.lstat(p, { bigint: true })
    const ok = isReg(after) && meta(after) === meta(st) && BigInt(buffer.length) === st.size
    must(ok, 'locked', `Changed: ${name}`)
    return { raw: buffer, fileId: idOf(st), snap: `${idOf(st)}:${buffer.length}:${sha(buffer)}` }
  } catch (e) {
    if (e instanceof ClaudeProfileSurfaceError) {
      throw e
    }
    const bad = e instanceof br.NodeFileNotRegularError || /^(ELOOP|ENOTDIR)$/.test(errCode(e))
    const msg = e instanceof br.NodeFileReadTooLargeError ? e.message : `Read: ${name}`
    throw surfErr(bad ? 'retained-conflict' : 'unreadable', msg)
  } finally {
    await fh?.close()
  }
}

export async function verifySlot(p: string, exp: string): Promise<'match' | 'absent' | 'mismatch'> {
  if (!isPresent(exp)) {
    const abs = exp === 'absent' && (await statNull(p).catch(() => 'err')) === null
    return abs ? 'match' : 'mismatch'
  }
  const chk = (r: { snap: string }) =>
    r.snap === 'absent' ? 'absent' : r.snap === exp ? 'match' : 'mismatch'
  return readVerifiedFile(p, Number(exp.split(':')[2])).then(chk, () => 'mismatch')
}

export async function assertNoSourceAlias(src: string, targetSnap: string): Promise<void> {
  const st = isPresent(targetSnap) ? await fsp.stat(src, { bigint: true }).catch(() => null) : null
  must(!st || !targetSnap.startsWith(`${idOf(st)}:`), 'retained-conflict', 'Source/target alias')
}

export async function writeExclusiveFile(p: string, data: Buffer) {
  must(data.length <= CLEANUP_MAX_BYTES, 'unreadable', 'Staged settings exceed limit')
  const fh = await fsp.open(p, 'wx', 0o600)
  try {
    await fh.writeFile(data)
    await fh.sync()
    const fileId = idOf(await fh.stat({ bigint: true }))
    return { fileId, snap: `${fileId}:${data.length}:${sha(data)}` }
  } finally {
    await fh.close()
  }
}

async function replaceChecked(target: string, data: Buffer, check: () => Promise<void>) {
  await check()
  const tmp = `${target}.${randomBytes(6).toString('hex')}.tmp`
  const { fileId } = await writeExclusiveFile(tmp, data)
  try {
    await (!isWin && fsp.chmod(tmp, 0o600))
    await check()
    await fsp.rename(tmp, target)
    return fileId
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {})
    throw e
  }
}

export const writePrivateJsonAtomic = (c: OwnedTxIdentity, p: string, val: unknown) =>
  replaceChecked(p, Buffer.from(`${JSON.stringify(val)}\n`, 'utf8'), async () => {
    must(dirname(p) === c.dir && (await verifyOwnedTxPaths(c)), 'retained-conflict', 'Tx dir')
  })

/** Identity-safe async marker publication that checks live profile.json and never downgrades. */
export async function publishClaudeProfileMarker(opts: {
  profile: paths.ClaudeProfileDescriptor
  cleanupVersion: number
  expectedHomeIdentity?: string
}): Promise<'written' | 'preserved-higher' | 'unchanged'> {
  const { profile: prof, cleanupVersion: cv, expectedHomeIdentity: exp } = opts
  must(Number.isSafeInteger(cv) && cv >= 1, 'invalid-profile', 'Cleanup version invalid')
  const check = async () => {
    await assertRealDir(dirname(prof.home))
    must(!exp || (await assertRealDir(prof.home)) === exp, 'retained-conflict', 'Home changed')
  }
  await check()
  const mPath = paths.claudeProfileMarkerPath(prof)
  const raw = (await readVerifiedFile(mPath, 64 * 1024)).raw
  const live = raw ? paths.validateProfileMarkerObject(flt.parseStrictProfileJson(raw), prof) : null
  if (live && (live.cleanupVersion ?? 0) >= cv) {
    return live.cleanupVersion === cv ? 'unchanged' : 'preserved-higher'
  }
  const body = Buffer.from(`${paths.formatProfileMarkerRecord(prof, cv)}\n`, 'utf8')
  return (await replaceChecked(mPath, body, check), 'written')
}

function isValidOp(o: unknown): o is ActiveOp {
  if (!isObj(o) || !hasKeys(o, OP_KEYS) || !flt.isValidSyncLedger(o.nextSync)) {
    return false
  }
  const f1 =
    isStr(o.surface, /^settings(\.local)?\.json$/) && isStr(o.kind, /^(replace|delete|sync-only)$/)
  const f2 = isStr(o.step, /^(target|sync)$/) && isStr(o.stage, /^(armed|disarming|committed)$/)
  const f3 = isStr(o.expectedTarget, KNOWN_RE) && isStr(o.expectedSync, KNOWN_RE)
  const [s, d, dec] = [
    o.stageSnap !== undefined,
    o.validationDecision !== undefined,
    o.validationDecision
  ]
  const delEnd = (o.stage === 'committed' || o.step === 'sync') && dec !== 'validated'
  const delDec = isPresent(String(o.expectedTarget)) && isStr(dec, /^(pending|validated|rejected)$/)
  const delOk = delDec && !(o.step === 'target' && s) && !delEnd
  const okSo = !(o.kind === 'sync-only' && o.step === 'target' && (o.stage !== 'committed' || s))
  const need =
    o.stage !== 'committed' && (o.step === 'sync' || (o.step === 'target' && o.kind === 'replace'))
  const okStg = (!s || isStr(o.stageSnap, PRESENT_RE)) && need === s
  return f1 && f2 && f3 && (o.kind === 'delete' ? delOk : !d) && okSo && okStg
}

export function parseTxRecord(raw: unknown, expHomeId: string): TxRecord | null {
  const h1 = isObj(raw) && hasKeys(raw, TX_KEYS) && raw.version === 1
  const h2 = h1 && raw.homeIdentity === expHomeId && isStr(raw.txId, /^[0-9a-f]{16,64}$/)
  const h3 = h2 && isStr(raw.homeIdentity, /^\d+:\d+$/) && isStr(raw.status, /^(active|done)$/)
  if (!h3 || !isObj(raw.baseline) || !isObj(raw.surfaces)) {
    return null
  }
  const { baseline: base, surfaces: surf, op } = raw
  const okB = (s: flt.LegacySurface) => {
    const b = base[s]
    const bOk = isObj(b) && hasKeys(b, BASE_KEYS) && isStr(b.target, SNAP_RE)
    return bOk && isStr(b.sync, SNAP_RE) && isStr(surf[s], /^(pending|done|conflict)$/)
  }
  const okM = hasKeys(base, SURF_SET) && hasKeys(surf, SURF_SET) && SURFACES.every(okB)
  const okDone = op === null && SURFACES.every((s) => surf[s] === 'done')
  const okAct = op === null || (isValidOp(op) && surf[op.surface] === 'pending')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated above.
  return okM && (raw.status === 'done' ? okDone : okAct) ? (raw as TxRecord) : null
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

/**
 * Settled POSIX boundary (Adjustment #3): after stage-to-target install succeeds, re-verify held
 * bytes and owned directory/file identity, unlinking only when unchanged. Any change observed
 * before unlink is retained as `'conflict'`. Writes through a non-cooperating already-open POSIX
 * file descriptor strictly after this check are outside the guarantee boundary.
 */
export async function retireHold(ctx: OwnedTxIdentity, hold: string, expSnap: string) {
  const okDir = isPresent(expSnap) && (await verifyOwnedTxPaths(ctx))
  const c = !isPresent(expSnap) ? 'absent' : okDir ? await verifySlot(hold, expSnap) : 'mismatch'
  if (c !== 'match') {
    return c === 'absent' ? ('absent' as const) : ('conflict' as const)
  }
  const [dev, ino] = expSnap.split(':')
  return HOLD_MAP[await unlinkVerifiedOwnedFile(ctx, hold, `${dev}:${ino}`)]
}
