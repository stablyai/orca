import { basename, dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { probeExclusiveMoveCapability } from '../../../filesystem/exclusive-move-probe'
import { errCode } from '../claude-profile-marker'
import * as rep from '../claude-profile-report'
import * as io from './claude-profile-cleanup-io'
import * as flt from './claude-profile-legacy-filter'
import type { CleanupOptions } from './claude-profile-cleanup-tx'

export type Step = 'target' | 'sync'
type Surf = flt.LegacySurface
const isSurfErr = (e: unknown): e is rep.ClaudeProfileSurfaceError =>
  e instanceof rep.ClaudeProfileSurfaceError

export const readPersonalFile = (src: string): ReturnType<typeof io.readVerifiedFile> =>
  io.assertRealDir(dirname(src)).then(
    () => io.readVerifiedFile(src),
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

export async function freezeInitialTx(args: {
  home: string
  dir: string
  homeId: string
  opts?: CleanupOptions
  blocked: Set<string>
  fail: (s: Surf, e: unknown) => void
  blockAll: (e: unknown) => void
}): Promise<io.TxRecord | null> {
  const { home, dir, homeId, opts, blocked, fail, blockAll } = args
  const pr = await probeExclusiveMoveCapability({
    probeParentDir: dir,
    sameVolumeDir: home,
    ...opts
  })
  if (!pr.supported) {
    return (
      blockAll(io.surfErr(pr.code === 'EXDEV' ? 'cross-filesystem' : 'failed', pr.reason)), null
    )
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
      io.readVerifiedFile(p).then(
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
    io.SURFACES.forEach(
      (s) => void (!blocked.has(s) && fail(s, io.surfErr('locked', 'Unestablished')))
    )
    return null
  }
  const txId = io.createTxId()
  return { version: 1, txId, homeIdentity: homeId, status: 'active', baseline, surfaces, op: null }
}

export function createTxOps(args: {
  home: string
  dir: string
  ctx: io.OwnedTxIdentity
  session: Awaited<ReturnType<typeof io.openCleanupSession>>['session']
  rec: io.TxRecord
  assertLive: () => Promise<void>
  save: () => Promise<void>
  hook: (name: string) => Promise<void>
}) {
  const { home, dir, ctx, session, rec, assertLive, save, hook } = args
  const slots = (s: Surf) => io.slotsFor(home, dir, s)
  const slotOf = (op: io.ActiveOp, st: Step) => {
    const [t, sg, hd, y, ySg, yHd] = slots(op.surface)
    return st === 'sync'
      ? ([y, ySg, yHd, op.expectedSync] as const)
      : ([t, sg, hd, op.expectedTarget] as const)
  }
  const settle = async (s: Surf, cf: boolean, msg?: string) => {
    ;[rec.surfaces[s], rec.op] = [cf ? 'conflict' : 'done', null]
    await save()
    if (cf) {
      throw io.surfErr('retained-conflict', msg ?? 'Held file modified')
    }
  }
  const resetOp = (op: io.ActiveOp, st: Step) => {
    if (st !== 'sync') {
      return void (rec.op = null)
    }
    const baseT = rec.baseline[op.surface].target
    Object.assign(op, {
      kind: 'sync-only',
      step: 'target',
      stage: 'committed',
      expectedTarget: baseT,
      stageSnap: undefined,
      validationDecision: undefined
    })
  }
  const stageExclusive = async (stage: string, next: Buffer) => {
    await assertLive()
    try {
      return await io.writeExclusiveFile(stage, next, ctx)
    } catch (e) {
      if (errCode(e) !== 'EEXIST') {
        throw e
      }
      const cur = await io.readVerifiedFile(stage)
      if (cur.raw) {
        const pref =
          cur.raw.length <= next.length && next.subarray(0, cur.raw.length).equals(cur.raw)
        if (!pref) {
          const qP = join(
            dir,
            `${basename(stage)}.quarantine-${cur.snap.split(':')[3].slice(0, 12)}`
          )
          await io.writeExclusiveFile(qP, cur.raw, ctx).catch(async (qe: unknown) => {
            if (errCode(qe) !== 'EEXIST') {
              throw qe
            }
            if (!(await io.readVerifiedFile(qP)).raw?.equals(cur.raw)) {
              throw io.surfErr('retained-conflict', 'Quarantine collision')
            }
          })
        }
        if ((await io.retireHold(ctx, stage, cur.snap)) === 'conflict') {
          throw io.surfErr('retained-conflict', 'Unarmed stage changed')
        }
      }
      return await io.writeExclusiveFile(stage, next, ctx)
    }
  }
  const rollback = async (op: io.ActiveOp, st: Step, d: string, force = false) => {
    await assertLive()
    const [target, stage, hold] = slotOf(op, st)
    await (op.stage !== 'disarming' && ((op.stage = 'disarming'), save()))
    const okH = await io.restoreHold(session, hold, target)
    const stR = op.stageSnap ? await io.retireHold(ctx, stage, op.stageSnap) : 'absent'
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
    const stSnap = next ? (await stageExclusive(stage, next)).snap : undefined
    const baseT = rec.baseline[op.surface].target
    const p0 = sync
      ? { kind: 'sync-only', validationDecision: undefined, expectedTarget: baseT }
      : {}
    Object.assign(op, { ...p0, step: st, stage: 'armed', stageSnap: stSnap })
    try {
      rec.op = op
      await save()
    } catch (e) {
      resetOp(op, st)
      await (stSnap && io.retireHold(ctx, stage, stSnap).catch(() => {}))
      throw e
    }
    await hook(sync ? 'after-sync-arm' : 'after-arm')
    const abort = async (d: string, force = false): Promise<never> => (
      await rollback(op, st, d, force),
      Promise.reject(io.surfErr('locked', d))
    )
    if (io.isPresent(exp)) {
      await assertLive()
      const mv = await session.move(target, hold)
      await (!mv.ok && abort(`Hold failed (${mv.code})`))
      await hook(sync ? 'after-sync-hold' : next ? 'after-hold' : 'after-delete-hold')
    }
    let [valid, rErr]: [boolean, unknown] = [false, undefined]
    try {
      await assertLive()
      const hOk = !io.isPresent(exp) || (await io.verifySlot(hold, exp)) === 'match'
      const sOk = !stSnap || (await io.verifySlot(stage, stSnap)) === 'match'
      valid = hOk && sOk && (!reval || (await reval()))
    } catch (e) {
      rErr = e
    }
    if (!valid) {
      void (op.kind === 'delete' && !sync && (op.validationDecision = 'rejected'))
      await rollback(op, st, rErr instanceof Error ? rErr.message : 'Inputs changed')
      throw isSurfErr(rErr) ? rErr : io.surfErr('locked', 'Inputs changed')
    }
    if (next) {
      await assertLive()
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
    await assertLive()
    return (await io.retireHold(ctx, hold, exp)) === 'conflict'
  }
  const finishSync = async (op: io.ActiveOp, hadC: boolean, syncDone = false) => {
    let cf = hadC
    if (!syncDone) {
      const desired = Buffer.from(`${JSON.stringify(op.nextSync)}\n`, 'utf8')
      const cur = await io.readVerifiedFile(slots(op.surface)[3])
      if (!cur.raw?.equals(desired)) {
        await (!io.snapsEqual(cur.snap, op.expectedSync) && settle(op.surface, true, 'Sync'))
        cf = (await swapSlot(op, 'sync', desired)) || cf
      }
    }
    await settle(op.surface, cf)
  }
  const checkStep = async (op: io.ActiveOp, st: Step) => {
    await assertLive()
    const [, stage, hold, exp] = slotOf(op, st)
    if (st === 'target' && op.kind === 'delete') {
      op.validationDecision = 'rejected'
      return (await rollback(op, 'target', 'Unvalidated delete hold'), false)
    }
    const s =
      op.stage === 'disarming'
        ? 'match'
        : op.stageSnap
          ? await io.verifySlot(stage, op.stageSnap)
          : 'mismatch'
    if (s === 'match') {
      return (await rollback(op, st, 'Competing file blocked rollback'), false)
    }
    await (s !== 'absent' && settle(op.surface, true, 'Staged file mismatch'))
    const hc = await io.verifySlot(hold, exp)
    const badH = (io.isPresent(exp) && hc === 'absent') || (exp === 'absent' && hc !== 'match')
    await (badH && settle(op.surface, true, 'Missing held evidence'))
    return true
  }
  return { slots, settle, swapSlot, finishSync, checkStep }
}
