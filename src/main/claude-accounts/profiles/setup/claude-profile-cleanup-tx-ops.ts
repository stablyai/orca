import { basename, dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { probeExclusiveMoveCapability } from '../../../filesystem/exclusive-move-probe'
import * as mk from '../claude-profile-marker'
import * as rep from '../claude-profile-report'
import * as io from './claude-profile-cleanup-io'
import * as flt from './claude-profile-legacy-filter'
import type { CleanupOptions } from './claude-profile-cleanup-tx'

export type Step = 'target' | 'sync'
type Surf = flt.LegacySurface
type Lk = Awaited<ReturnType<typeof io.openCleanupSession>>
type FailFn = (s: Surf, e: unknown) => void
const { readVerifiedFile: rdV, verifySlot: vSlot, retireHold: retH, isPresent, surfErr: sErr } = io
const isSurfErr = (e: unknown): e is rep.ClaudeProfileSurfaceError =>
  e instanceof rep.ClaudeProfileSurfaceError
export const readPersonalFile = (src: string): ReturnType<typeof io.readVerifiedFile> =>
  io.assertRealDir(dirname(src)).then(
    () => rdV(src),
    (e: unknown) => (isDefinitiveAbsence(e) ? { snap: 'absent' as const } : Promise.reject(e))
  )
export function safeBaselineSync(s: Surf, tRaw: Buffer, sRaw: Buffer | undefined, defer: boolean) {
  const run = (cur: Buffer) => flt.planLegacySettingsMigration(s, cur, sRaw, undefined, defer)
  let p: flt.LegacyPlan
  try {
    p = run(tRaw)
  } catch {
    p = run(Buffer.from('{}'))
  }
  return p.kind === 'skip' ? {} : p.nextRecord
}
export async function freezeInitialTx(
  home: string,
  lk: Lk,
  opts: CleanupOptions | undefined,
  blocked: Set<string>,
  fail: FailFn,
  blk: (e: unknown) => void
): Promise<io.TxRecord | null> {
  const { dir, homeId } = lk
  const pr = await probeExclusiveMoveCapability({
    probeParentDir: dir,
    sameVolumeDir: home,
    ...opts
  })
  if (!pr.supported) {
    return (blk(sErr(pr.code === 'EXDEV' ? 'cross-filesystem' : 'failed', pr.reason)), null)
  }
  const un = () => ({ target: 'unestablished', sync: 'unestablished' })
  const baseline = { 'settings.json': un(), 'settings.local.json': un() }
  const surfaces: io.TxRecord['surfaces'] = {
    'settings.json': 'pending',
    'settings.local.json': 'pending'
  }
  let retryable = false
  for (const s of io.SURFACES) {
    const [old, [tP, , , yP]] = [await io.inspectOldDraft(home, s), io.slotsFor(home, dir, s)]
    let perm = false
    const grab = (p: string) =>
      rdV(p).then(
        (r) => r.snap,
        (e: unknown) => {
          void (!blocked.has(s) && fail(s, e))
          const isP = isSurfErr(e) && e.code === 'retained-conflict'
          return (void (isP ? (perm = true) : (retryable = true)), 'unestablished')
        }
      )
    baseline[s] = { target: await grab(tP), sync: await grab(yP) }
    surfaces[s] = old === 'done' ? 'done' : old === 'pending' || perm ? 'conflict' : 'pending'
  }
  if (retryable) {
    io.SURFACES.forEach((s) => void (!blocked.has(s) && fail(s, sErr('locked', 'Unestablished'))))
    return null
  }
  const hdr = { version: 1 as const, txId: io.createTxId(), homeIdentity: homeId }
  return { ...hdr, status: 'active', baseline, surfaces, op: null }
}

export function createTxOps(
  home: string,
  lk: Lk,
  rec: io.TxRecord,
  live: () => Promise<void>,
  save: () => Promise<void>,
  hook: (n: string) => Promise<void>
) {
  const { dir, session } = lk
  const ctx: io.OwnedTxIdentity = lk
  const slots = (s: Surf) => io.slotsFor(home, dir, s)
  const slotOf = (op: io.ActiveOp, st: Step) => {
    const [t, sg, hd, y, ySg, yHd] = slots(op.surface)
    const [a, b] = [
      [y, ySg, yHd, op.expectedSync],
      [t, sg, hd, op.expectedTarget]
    ] as const
    return st === 'sync' ? a : b
  }
  const settle = async (s: Surf, cf: boolean, msg?: string) => {
    ;[rec.surfaces[s], rec.op] = [cf ? 'conflict' : 'done', null]
    await save()
    mk.req(!cf, 'retained-conflict', msg ?? 'Held file modified')
  }
  const resetOp = (op: io.ActiveOp, st: Step) => {
    const r = { kind: 'sync-only', step: 'target', stage: 'committed', stageSnap: undefined }
    const bT = rec.baseline[op.surface].target
    void (st !== 'sync'
      ? (rec.op = null)
      : Object.assign(op, r, { expectedTarget: bT, validationDecision: undefined }))
  }
  const stageEx = async (stage: string, next: Buffer) => {
    await live()
    try {
      return await io.writeExclusiveFile(stage, next, ctx)
    } catch (e) {
      if (mk.errCode(e) !== 'EEXIST') {
        throw e
      }
      const cur = await rdV(stage)
      if (cur.raw) {
        if (cur.raw.length > next.length || !next.subarray(0, cur.raw.length).equals(cur.raw)) {
          const tag = cur.snap.split(':')[3].slice(0, 12)
          const q = join(dir, `${basename(stage)}.quarantine-${tag}`)
          await io.writeExclusiveFile(q, cur.raw, ctx).catch(async (qe: unknown) => {
            const ex = mk.errCode(qe) === 'EEXIST'
            if (!ex || !(await rdV(q)).raw?.equals(cur.raw)) {
              throw ex ? sErr('retained-conflict', 'Quarantine collision') : qe
            }
          })
        }
        const r = await retH(ctx, stage, cur.snap)
        mk.req(r !== 'conflict', 'retained-conflict', 'Stage changed')
      }
      return await io.writeExclusiveFile(stage, next, ctx)
    }
  }
  const rollback = async (op: io.ActiveOp, st: Step, d: string, force = false) => {
    await live()
    const [target, stage, hold] = slotOf(op, st)
    await (op.stage !== 'disarming' && ((op.stage = 'disarming'), save()))
    const okH = await io.restoreHold(session, hold, target)
    const stR = op.stageSnap ? await retH(ctx, stage, op.stageSnap) : 'absent'
    await ((force || !okH || stR === 'conflict') && settle(op.surface, true, d))
    resetOp(op, st)
    await save()
  }
  const swapSlot = async (
    op: io.ActiveOp,
    st: Step,
    next: Buffer | null,
    reval?: () => Promise<boolean>
  ) => {
    const [sync, [target, stage, hold, exp]] = [st === 'sync', slotOf(op, st)]
    const stSnap = next ? (await stageEx(stage, next)).snap : undefined
    const bT = rec.baseline[op.surface].target
    const p0 = sync ? { kind: 'sync-only', validationDecision: undefined, expectedTarget: bT } : {}
    Object.assign(op, { ...p0, step: st, stage: 'armed', stageSnap: stSnap })
    try {
      rec.op = op
      await save()
    } catch (e) {
      resetOp(op, st)
      await (stSnap && retH(ctx, stage, stSnap).catch(() => {}))
      throw e
    }
    await hook(sync ? 'after-sync-arm' : 'after-arm')
    const abort = async (d: string, force = false): Promise<never> => {
      await rollback(op, st, d, force)
      throw sErr('locked', d)
    }
    if (isPresent(exp)) {
      await live()
      const mv = await session.move(target, hold)
      await (!mv.ok && abort(`Hold failed (${mv.code})`))
      await hook(sync ? 'after-sync-hold' : next ? 'after-hold' : 'after-delete-hold')
    }
    let [valid, rErr]: [boolean, unknown] = [false, undefined]
    try {
      await live()
      const hOk = !isPresent(exp) || (await vSlot(hold, exp)) === 'match'
      const sOk = !stSnap || (await vSlot(stage, stSnap)) === 'match'
      valid = hOk && sOk && (!reval || (await reval()))
    } catch (e) {
      rErr = e
    }
    if (!valid) {
      void (op.kind === 'delete' && !sync && (op.validationDecision = 'rejected'))
      await rollback(op, st, rErr instanceof Error ? rErr.message : 'Inputs changed')
      throw isSurfErr(rErr) ? rErr : sErr('locked', 'Inputs changed')
    }
    if (next) {
      await live()
      const pub = await session.move(stage, target)
      await (!pub.ok && abort(`Install failed (${pub.code})`, pub.kind === 'occupied'))
      await hook(sync ? 'after-sync-install' : 'after-install')
    }
    const p1 = sync
      ? { step: 'sync' }
      : op.kind === 'delete'
        ? { validationDecision: 'validated' }
        : {}
    Object.assign(op, { ...p1, stage: 'committed', stageSnap: undefined })
    await save()
    await hook(sync ? 'after-sync-commit' : 'after-commit')
    await live()
    return (await retH(ctx, hold, exp)) === 'conflict'
  }
  const finishSync = async (op: io.ActiveOp, hadC: boolean, syncDone = false) => {
    let cf = hadC
    if (!syncDone) {
      const des = Buffer.from(`${JSON.stringify(op.nextSync)}\n`)
      const cur = await rdV(slots(op.surface)[3])
      if (!cur.raw?.equals(des)) {
        await (!io.snapsEqual(cur.snap, op.expectedSync) && settle(op.surface, true, 'Sync'))
        cf = (await swapSlot(op, 'sync', des)) || cf
      }
    }
    await settle(op.surface, cf)
  }
  const checkStep = async (op: io.ActiveOp, st: Step) => {
    await live()
    const [target, stage, hold, exp] = slotOf(op, st)
    if (st === 'target' && op.kind === 'delete') {
      op.validationDecision = 'rejected'
      return (await rollback(op, 'target', 'Unvalidated delete hold'), false)
    }
    const stS = op.stageSnap ? await vSlot(stage, op.stageSnap) : 'mismatch'
    const s = op.stage === 'disarming' ? 'match' : stS
    if (s === 'match') {
      return (await rollback(op, st, 'Competing file blocked rollback'), false)
    }
    await (s !== 'absent' && settle(op.surface, true, 'Staged file mismatch'))
    const [tCur, hc] = [await rdV(target), await vSlot(hold, exp)]
    const badH = (isPresent(exp) && hc === 'absent') || (exp === 'absent' && hc !== 'match')
    if (tCur.snap === op.stageSnap) {
      return (await (badH && settle(op.surface, true, 'Missing held evidence')), true)
    }
    if (tCur.snap === 'absent') {
      await (badH && settle(op.surface, true, 'Missing held evidence'))
      const modH = isPresent(exp) && hc !== 'match'
      return (await rollback(op, st, 'Missing staged target', modH), false)
    }
    throw sErr('retained-conflict', 'Public target does not match staged install')
  }
  return { slots, settle, swapSlot, finishSync, checkStep }
}
