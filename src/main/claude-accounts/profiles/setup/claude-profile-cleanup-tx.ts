import { join } from 'node:path'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { runSerializedForClaudeConfig } from '../../../claude/configuration/claude-global-config-lock'
import * as mk from '../claude-profile-marker'
import * as paths from '../claude-profile-paths'
import * as rep from '../claude-profile-report'
import * as io from './claude-profile-cleanup-io'
import * as flt from './claude-profile-legacy-filter'
import * as recM from './claude-profile-cleanup-recover'
import * as opsM from './claude-profile-cleanup-tx-ops'

export type CleanupOptions = {
  program?: string
  spawn?: PipedProcessSpawner
  onStep?: (s: string) => void | Promise<void>
  beforeMarker?: () => void | Promise<void>
}
export type CleanupResult = {
  allDone: boolean
  handled: Set<string>
  blocked: Set<string>
  homeLost?: boolean
}
type Surf = flt.LegacySurface
type OpK = io.ActiveOp['kind']
const { readVerifiedFile: rdV, retireHold: retH, snapsEqual: eqS, surfErr: sErr, SURFACES } = io
const parseJ = flt.parseStrictProfileJson
const dirId = (d: string) => io.assertRealDir(d).catch(() => '')
const mkOp = (
  s: Surf,
  k: OpK,
  st: io.ActiveOp['stage'],
  b: io.SurfaceBaseline,
  y: Record<string, unknown>
): io.ActiveOp =>
  Object.assign(
    {
      surface: s,
      kind: k,
      step: 'target' as const,
      stage: st,
      expectedTarget: b.target,
      expectedSync: b.sync,
      nextSync: y
    },
    k === 'delete' ? { validationDecision: 'pending' as const } : {}
  )

export async function runLegacySettingsCleanup(
  profile: paths.ClaudeProfileDescriptor,
  defaultHome: string,
  defer: boolean,
  isPriv: (source: string, kind: 'settings' | 'shared') => Promise<boolean>,
  report: rep.ClaudeProfileReport,
  opts?: CleanupOptions,
  afterCleanup?: (result: CleanupResult) => Promise<void>
): Promise<CleanupResult> {
  const [home, handled, blocked] = [profile.home, new Set<string>(), new Set<string>()]
  let homeLost = false
  const fail = (s: Surf, e: unknown) =>
    void (blocked.add(s), (report.surfaces[s] = 'failed'), rep.warnClaudeProfile(report, s, e))
  const out = (allDone: boolean): CleanupResult => ({ allDone, handled, blocked, homeLost })
  const blk = (e: unknown) => (SURFACES.forEach((s) => fail(s, e)), out(false))
  const fin = async (res: CleanupResult) => (await afterCleanup?.(res), res)
  return runSerializedForClaudeConfig(home, async () => {
    let lk: Awaited<ReturnType<typeof io.openCleanupSession>>
    try {
      lk = await io.openCleanupSession(home, opts)
    } catch (e) {
      const lost = !(await dirId(home)) || !(await recM.txAbsent(home))
      return ((homeLost = homeLost || lost), await fin(blk(e)))
    }
    const { dir, txPath, session, homeId, retireDir, retireDirId } = lk
    const ctx: io.OwnedTxIdentity = lk
    const live = async () => {
      mk.req(session.held(), 'locked', 'Cleanup session no longer held')
      const [h, ok] = await Promise.all([dirId(home), io.verifyOwnedTxPaths(ctx)])
      homeLost = homeLost || h !== homeId
      mk.req(h === homeId && ok, 'retained-conflict', 'Profile home or tx directory changed')
    }
    let [afterRan, homeVerified] = [false, false]
    try {
      await live()
      const mRead = await rdV(paths.claudeProfileMarkerPath(profile))
      mk.req(Boolean(mRead.raw), 'retained-conflict', 'Marker missing')
      const cv = paths.validateProfileMarkerObject(parseJ(mRead.raw!), profile)
      const txRead = await rdV(txPath)
      let txFileId = txRead.fileId ?? ''
      const rawTx = txRead.raw ? parseJ(txRead.raw) : null
      const parsed = rawTx ? io.parseTxRecord(rawTx, homeId) : null
      if (txRead.raw && !parsed) {
        return ((homeLost = true), await fin(blk(sErr('retained-conflict', 'Bad'))))
      }
      homeVerified = true
      await recM.recoverRetireItem(lk, profile, cv.cleanupVersion, parsed, live)
      if ((cv.cleanupVersion ?? 0) >= paths.CLAUDE_PROFILE_CLEANUP_VERSION) {
        const ret = parsed?.status === 'done' && txFileId
        await (ret && io.retireCompletedCleanupTx({ ...ctx, txPath, txFileId }))
        return await fin(out(true))
      }
      const slots = (s: Surf) => io.slotsFor(home, dir, s)
      let rec: io.TxRecord
      const save = async () =>
        void (await live(), (txFileId = await io.writePrivateJsonAtomic(ctx, txPath, rec)))
      if (parsed) {
        await recM.reclaimTxStage(ctx, txPath, homeId, (rec = parsed))
        void (rec.status === 'done' && SURFACES.forEach((s) => handled.add(s)))
      } else {
        await recM.reclaimTxStage(ctx, txPath, homeId, null)
        const fresh = await opsM.freezeInitialTx(home, lk, opts, blocked, fail, blk)
        if (!fresh) {
          return await fin(out(false))
        }
        await ((rec = fresh), save())
      }
      const hook = async (n: string) => void (await opts?.onStep?.(n))
      const ops = opsM.createTxOps(home, lk, rec, live, save, hook)
      const blkRest = (m: string) => {
        const open = (r: Surf) => !handled.has(r) && !blocked.has(r) && rec.surfaces[r] !== 'done'
        SURFACES.forEach((r) => void (open(r) && fail(r, sErr('locked', m))))
      }
      const recDone = (s: Surf, o: rep.ClaudeProfileSurfaceOutcome) =>
        void (handled.add(s), (report.surfaces[s] = o))
      if (rec.op) {
        const op = rec.op
        let halted = false
        try {
          const [[, , hd, y, , yHd], tB] = [slots(op.surface), rec.baseline[op.surface].target]
          if (op.step === 'sync' && op.stage === 'committed') {
            const okY = (await rdV(y)).raw?.equals(Buffer.from(`${JSON.stringify(op.nextSync)}\n`))
            mk.req(Boolean(okY), 'retained-conflict', 'Committed sync ledger mismatch')
            const [tC, sC] = [await retH(ctx, hd, tB), await retH(ctx, yHd, op.expectedSync)]
            await ops.settle(op.surface, tC === 'conflict' || sC === 'conflict')
            recDone(op.surface, 'synced')
          } else {
            const needT = op.step === 'target' && op.stage !== 'committed'
            if (!needT || (await ops.checkStep(op, 'target'))) {
              await (needT &&
                (Object.assign(op, { stage: 'committed', stageSnap: undefined }), save()))
              const tC = (await retH(ctx, hd, tB)) === 'conflict'
              const sD = op.step === 'sync' && (await ops.checkStep(op, 'sync'))
              const sc = { step: 'sync', stage: 'committed', stageSnap: undefined }
              await (sD && (Object.assign(op, sc), save()))
              const sC = sD && (await retH(ctx, yHd, op.expectedSync)) === 'conflict'
              await ops.finishSync(op, tC || sC, sD)
              recDone(op.surface, 'synced')
            }
          }
        } catch (e) {
          void (fail(op.surface, e), (halted = true))
        }
        if (halted || rec.op !== null) {
          return (blkRest('Cleanup recovery incomplete'), await fin(out(false)))
        }
      }
      const markDone = async (s: Surf, o: rep.ClaudeProfileSurfaceOutcome) =>
        void ((rec.surfaces[s] = 'done'), await save(), recDone(s, o))
      const syncOnly = async (s: Surf, y: Record<string, unknown>) => {
        const op = (rec.op = mkOp(s, 'sync-only', 'committed', rec.baseline[s], y))
        await save()
        await ops.finishSync(op, false)
      }
      for (const s of SURFACES) {
        if (rec.surfaces[s] !== 'pending') {
          const cf = rec.surfaces[s] === 'conflict' && !blocked.has(s)
          void (cf && fail(s, sErr('retained-conflict', 'Conflict')))
          continue
        }
        try {
          await live()
          const base = rec.baseline[s]
          mk.req(base.target !== 'unestablished' && base.sync !== 'unestablished', 'unreadable', s)
          const [[t, , , y], src] = [slots(s), join(defaultHome, s)]
          const tR = await rdV(t)
          if (!eqS(tR.snap, base.target)) {
            const yR = await rdV(y)
            await (!eqS(yR.snap, base.sync) && ops.settle(s, true, 'Sync ledger changed'))
            void (yR.raw && flt.validateSyncLedger(parseJ(yR.raw)))
            const rdP = tR.raw && !(await isPriv(src, 'settings'))
            const sR = rdP ? await opsM.readPersonalFile(src) : null
            if (sR && !(s === 'settings.local.json' && !sR.raw)) {
              await syncOnly(s, opsM.safeBaselineSync(s, tR.raw!, sR.raw, defer))
              recDone(s, 'unchanged')
            } else {
              await markDone(s, 'unchanged')
            }
            continue
          }
          if (await isPriv(src, 'settings')) {
            await markDone(s, 'absent')
            continue
          }
          await io.assertNoSourceAlias(src, tR.snap)
          const [sR, yR] = await Promise.all([opsM.readPersonalFile(src), rdV(y)])
          await (!eqS(yR.snap, base.sync) && ops.settle(s, true, 'Sync ledger changed'))
          const seeded = recM.seedSyncRaw(tR.raw, sR.raw, yR.raw)
          const plan = flt.planLegacySettingsMigration(s, tR.raw, sR.raw, seeded, defer)
          if (plan.kind === 'skip') {
            await markDone(s, plan.outcome)
            continue
          }
          if (plan.kind === 'noop') {
            await syncOnly(s, plan.nextRecord)
          } else {
            const op = mkOp(s, plan.kind, 'armed', base, plan.nextRecord)
            const reval = async () => {
              const [rS, rY] = await Promise.all([opsM.readPersonalFile(src), rdV(y)])
              return eqS(rY.snap, base.sync) && (sR.raw ? Boolean(rS.raw?.equals(sR.raw)) : !rS.raw)
            }
            const next = plan.nextText ? Buffer.from(plan.nextText, 'utf8') : null
            await ops.finishSync(op, await ops.swapSlot(op, 'target', next, reval))
          }
          recDone(s, plan.outcome)
        } catch (e) {
          fail(s, e)
          if (!session.held() || rec.op !== null || homeLost) {
            blkRest('Cleanup interrupted')
            break
          }
        }
      }
      homeLost = homeLost || (await dirId(home)) !== homeId
      const doneAll = SURFACES.every((s) => rec.surfaces[s] === 'done')
      const allDone = !homeLost && !rec.op && doneAll && session.held()
      await (allDone && rec.status !== 'done' && ((rec.status = 'done'), save()))
      const res = ((afterRan = true), out(allDone))
      await afterCleanup?.(res)
      if (allDone) {
        try {
          await (await live(), await opts?.beforeMarker?.(), live())
          await recM.reclaimMarkerStage(profile, ctx, live)
          const pO = {
            profile,
            cleanupVersion: paths.CLAUDE_PROFILE_CLEANUP_VERSION,
            expectedHomeIdentity: homeId
          }
          await io.publishClaudeProfileMarker({ ...pO, session, retireDir, retireDirId })
          const r = await io.retireCompletedCleanupTx({ ...ctx, txPath, txFileId })
          void (
            r === 'refused' &&
            rep.warnClaudeProfile(report, 'profile', sErr('retained-conflict', 'Tx retire refused'))
          )
        } catch (e) {
          if (!(e instanceof rep.ClaudeProfileSurfaceError)) {
            throw e
          }
          rep.warnClaudeProfile(report, 'profile', e)
        }
      }
      return res
    } catch (e) {
      if (afterRan) {
        throw e
      }
      return ((homeLost = homeLost || !homeVerified), await fin(blk(e)))
    } finally {
      await session.close().catch(() => {})
    }
  })
}
