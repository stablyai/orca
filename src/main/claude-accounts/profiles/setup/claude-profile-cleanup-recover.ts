import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import * as mk from '../claude-profile-marker'
import * as paths from '../claude-profile-paths'
import * as io from './claude-profile-cleanup-io'
import * as flt from './claude-profile-legacy-filter'
import * as priv from './claude-profile-private-settings'
import * as ps from './claude-profile-settings'

type Desc = paths.ClaudeProfileDescriptor
type Tx = io.TxRecord | null
type Ctx = io.OwnedTxIdentity
const stN = (p: string) => fsp.lstat(p, { bigint: true }).catch(() => null)
const rdN = (p: string, m?: number) => io.readVerifiedFile(p, m).catch(() => null)
const reg1 = (s: Awaited<ReturnType<typeof stN>>) => Boolean(mk.isFile(s) && s.nlink === 1n)
const dId = (d: string) => io.assertRealDir(d).catch(() => '')
const mkB = (p: Desc) =>
  Buffer.from(`${paths.formatProfileMarkerRecord(p, paths.CLAUDE_PROFILE_CLEANUP_VERSION)}\n`)
const txOf = (raw: Buffer, hId: string) => {
  try {
    return io.parseTxRecord(flt.parseStrictProfileJson(raw), hId)
  } catch {
    return null
  }
}
const ownTx = (p: Tx, rec: Tx) =>
  Boolean(p && (rec ? p.txId === rec.txId : p.status === 'active' && p.op === null))
const sameD = (c: Ctx) =>
  Promise.all([dId(c.parentDir), dId(c.retireDir!)]).then(
    ([p, r]) => p === c.parentId && r === c.retireDirId
  )
export function seedSyncRaw(tRaw?: Buffer, sRaw?: Buffer, yRaw?: Buffer): Buffer | undefined {
  if (!tRaw || !sRaw || !yRaw) {
    return yRaw
  }
  const pJ = flt.parseStrictProfileJson
  const [cur, per, sync] = [pJ(tRaw), pJ(sRaw), flt.validateSyncLedger(pJ(yRaw))]
  const next: Record<string, unknown> = { ...sync }
  let chg = false
  for (const [k, value] of Object.entries(ps.digestSettings(priv.selectSharedSettings(per)))) {
    const d = { value, enumerable: true, writable: true, configurable: true }
    const miss = Object.hasOwn(cur, k) && !Object.hasOwn(next, k)
    void (miss && (Object.defineProperty(next, k, d), (chg = true)))
  }
  return chg ? Buffer.from(JSON.stringify(next), 'utf8') : yRaw
}
export async function recoverRetireItem(
  lk: Awaited<ReturnType<typeof io.openCleanupSession>>,
  profile: Desc,
  cv: number | null,
  rec: Tx,
  live: () => Promise<void>
): Promise<void> {
  const c: Ctx = lk
  const [home, item] = [profile.home, join(lk.retireDir, 'item')]
  const cur = reg1(await stN(item)) ? await rdN(item) : null
  if (!cur?.raw) {
    return
  }
  const [op, doneV] = [rec?.op, (cv ?? 0) >= paths.CLAUDE_PROFILE_CLEANUP_VERSION]
  let ok = Boolean(op?.stage === 'disarming' && op.stageSnap && cur.snap === op.stageSnap)
  if (!ok && op && (op.step === 'sync' || op.stage === 'committed')) {
    const tB = rec!.baseline[op.surface].target
    ok = io.isPresent(tB) && cur.snap === tB
    if (!ok && op.step === 'sync' && op.stage === 'committed' && cur.snap === op.expectedSync) {
      const yCur = await rdN(io.slotsFor(home, lk.dir, op.surface)[3])
      ok = Boolean(yCur?.raw?.equals(Buffer.from(`${JSON.stringify(op.nextSync)}\n`)))
    }
  }
  const pTx = !ok ? txOf(cur.raw, lk.homeId) : null
  ok = ok || Boolean(pTx && ((pTx.status === 'done' && doneV) || ownTx(pTx, rec)))
  if (ok || ((rec?.status === 'done' || doneV) && cur.raw.equals(mkB(profile)))) {
    const [dOk, st2] = (await live(), await Promise.all([sameD(c), stN(item)]))
    await (dOk && reg1(st2) && mk.idOf(st2!) === cur.fileId && fsp.unlink(item))
  }
}
export async function reclaimTxStage(c: Ctx, txP: string, hId: string, rec: Tx) {
  const [sp, st] = [`${txP}.stage`, await stN(`${txP}.stage`)]
  const cur = reg1(st) && st!.size > 0n ? await rdN(sp) : null
  await (cur?.raw && ownTx(txOf(cur.raw, hId), rec) && io.retireHold(c, sp, cur.snap))
}
export async function reclaimMarkerStage(p: Desc, c: Ctx, live: () => Promise<void>) {
  const [mp, item] = [paths.claudeProfileMarkerPath(p), join(c.retireDir!, 'item')]
  const [sp, hp] = [`${mp}.stage`, `${mp}.held`]
  await ((await stN(sp)) &&
    mk.withMarkerLockAsync(mp, async () => {
      const [hSt, st] = (await live(), await Promise.all([stN(hp), stN(sp)]))
      const cur = !hSt && reg1(st) && st!.size > 0n ? await rdN(sp, 65536) : null
      const go = cur?.raw?.equals(mkB(p)) && (await live(), await sameD(c))
      if (go && (await c.session!.move!(sp, item).catch(() => null))?.ok) {
        const v = c.session!.held() && (await sameD(c)) && (await io.verifySlot(item, cur!.snap))
        await (v === 'match' ? fsp.unlink(item) : c.session!.move!(item, sp).catch(() => {}))
      }
    }))
}
