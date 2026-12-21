import { join } from 'node:path'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { runSerializedForClaudeConfig } from '../../../claude/configuration/claude-global-config-lock'
import * as paths from '../claude-profile-paths'
import * as rep from '../claude-profile-report'
import * as io from './claude-profile-cleanup-io'
import * as flt from './claude-profile-legacy-filter'
import * as opsMod from './claude-profile-cleanup-tx-ops'

export type CleanupOptions = {
  program?: string
  spawn?: PipedProcessSpawner
  onStep?: (s: string) => void | Promise<void>
  beforeMarker?: () => void | Promise<void>
}
export type CleanupResult = { allDone: boolean; handled: Set<string>; blocked: Set<string> }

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
  const fail = (s: flt.LegacySurface, e: unknown) => {
    blocked.add(s)
    report.surfaces[s] = 'failed'
    rep.warnClaudeProfile(report, s, e)
  }
  const out = (allDone: boolean): CleanupResult => ({ allDone, handled, blocked })
  const blockAll = (e: unknown) => (io.SURFACES.forEach((s) => fail(s, e)), out(false))
  const finishWith = async (res: CleanupResult) => (await afterCleanup?.(res), res)
  return runSerializedForClaudeConfig(home, async () => {
    let locked: Awaited<ReturnType<typeof io.openCleanupSession>>
    try {
      locked = await io.openCleanupSession(home, opts)
    } catch (e) {
      return await finishWith(blockAll(e))
    }
    const { dir, txPath, session, homeId, parentDir, parentId, dirId, retireDir, retireDirId } =
      locked
    const ctx: io.OwnedTxIdentity = {
      parentDir,
      parentId,
      dir,
      dirId,
      retireDir,
      retireDirId,
      session
    }
    const assertLive = async () => {
      if (!session.held()) {
        throw io.surfErr('locked', 'Cleanup session no longer held')
      }
      const [h, ok] = await Promise.all([
        io.assertRealDir(home).catch(() => ''),
        io.verifyOwnedTxPaths(ctx)
      ])
      if (h !== homeId || !ok) {
        throw io.surfErr('retained-conflict', 'Profile home or transaction directory changed')
      }
    }
    let afterRan = false
    try {
      await assertLive()
      const mRead = await io.readVerifiedFile(paths.claudeProfileMarkerPath(profile))
      if (!mRead.raw) {
        return await finishWith(blockAll(io.surfErr('retained-conflict', 'Marker missing')))
      }
      const cv = paths.validateProfileMarkerObject(flt.parseStrictProfileJson(mRead.raw), profile)
      const txRead = await io.readVerifiedFile(txPath)
      let txFileId = txRead.fileId ?? ''
      const parseTx = (raw: Buffer) => io.parseTxRecord(flt.parseStrictProfileJson(raw), homeId)
      if ((cv.cleanupVersion ?? 0) >= paths.CLAUDE_PROFILE_CLEANUP_VERSION) {
        const p = txRead.raw && txFileId ? parseTx(txRead.raw) : null
        await (p?.status === 'done' && io.retireCompletedCleanupTx({ ...ctx, txPath, txFileId }))
        return await finishWith(out(true))
      }
      const slots = (s: flt.LegacySurface) => io.slotsFor(home, dir, s)
      let rec: io.TxRecord
      const save = async () => {
        await assertLive()
        txFileId = await io.writePrivateJsonAtomic(ctx, txPath, rec)
      }
      if (txRead.raw) {
        const parsed = parseTx(txRead.raw)
        if (!parsed) {
          return await finishWith(blockAll(io.surfErr('retained-conflict', 'Invalid tx record')))
        }
        rec = parsed
        void (rec.status === 'done' && io.SURFACES.forEach((s) => handled.add(s)))
      } else {
        const fresh = await opsMod.freezeInitialTx({
          home,
          dir,
          homeId,
          opts,
          blocked,
          fail,
          blockAll
        })
        if (!fresh) {
          return await finishWith(out(false))
        }
        rec = fresh
        await save()
      }
      const hook = async (n: string) => void (await opts?.onStep?.(n))
      const ops = opsMod.createTxOps({ home, dir, ctx, session, rec, assertLive, save, hook })
      const blockRest = (msg: string) =>
        io.SURFACES.forEach((r) => {
          if (!handled.has(r) && !blocked.has(r) && rec.surfaces[r] !== 'done') {
            fail(r, io.surfErr('locked', msg))
          }
        })
      const recordDone = (s: flt.LegacySurface, outcome: rep.ClaudeProfileSurfaceOutcome) => {
        handled.add(s)
        report.surfaces[s] = outcome
      }
      if (rec.op) {
        const op = rec.op
        let halted = false
        try {
          const [, , hd, , , yHd] = slots(op.surface)
          const tBase = rec.baseline[op.surface].target
          if (op.step === 'sync' && op.stage === 'committed') {
            const tC = (await io.retireHold(ctx, hd, tBase)) === 'conflict'
            const sC = (await io.retireHold(ctx, yHd, op.expectedSync)) === 'conflict'
            await ops.settle(op.surface, tC || sC)
            recordDone(op.surface, 'synced')
          } else {
            const needT = op.step === 'target' && op.stage !== 'committed'
            if (!needT || (await ops.checkStep(op, 'target'))) {
              await (needT &&
                (Object.assign(op, { stage: 'committed', stageSnap: undefined }), save()))
              const tC = (await io.retireHold(ctx, hd, tBase)) === 'conflict'
              const sDone = op.step === 'sync' && (await ops.checkStep(op, 'sync'))
              await (sDone &&
                (Object.assign(op, { step: 'sync', stage: 'committed', stageSnap: undefined }),
                save()))
              const sC = sDone && (await io.retireHold(ctx, yHd, op.expectedSync)) === 'conflict'
              await ops.finishSync(op, tC || sC, sDone)
              recordDone(op.surface, 'synced')
            }
          }
        } catch (e) {
          fail(op.surface, e)
          halted = true
        }
        if (halted || rec.op !== null) {
          return (blockRest('Cleanup recovery incomplete'), await finishWith(out(false)))
        }
      }
      const markDone = async (s: flt.LegacySurface, outcome: rep.ClaudeProfileSurfaceOutcome) => {
        rec.surfaces[s] = 'done'
        await save()
        recordDone(s, outcome)
      }
      const syncOnly = async (s: flt.LegacySurface, nextSync: Record<string, unknown>) => {
        const b = rec.baseline[s]
        const op: io.ActiveOp = {
          surface: s,
          kind: 'sync-only',
          step: 'target',
          stage: 'committed',
          expectedTarget: b.target,
          expectedSync: b.sync,
          nextSync
        }
        rec.op = op
        await save()
        await ops.finishSync(op, false)
      }
      for (const s of io.SURFACES) {
        if (rec.surfaces[s] !== 'pending') {
          void (
            rec.surfaces[s] === 'conflict' &&
            !blocked.has(s) &&
            fail(s, io.surfErr('retained-conflict', 'Conflict'))
          )
          continue
        }
        try {
          await assertLive()
          const base = rec.baseline[s]
          if (base.target === 'unestablished' || base.sync === 'unestablished') {
            throw io.surfErr('unreadable', `Unestablished ${s}`)
          }
          const [[t, , , y], src] = [slots(s), join(defaultHome, s)]
          const tR = await io.readVerifiedFile(t)
          if (!io.snapsEqual(tR.snap, base.target)) {
            const seed =
              base.sync === 'absent' && Boolean(tR.raw) && !(await isPriv(src, 'settings'))
            const yR = seed ? await io.readVerifiedFile(y) : null
            const sR = yR?.snap === 'absent' ? await opsMod.readPersonalFile(src) : null
            if (sR && !(s === 'settings.local.json' && !sR.raw)) {
              await syncOnly(s, opsMod.safeBaselineSync(s, tR.raw!, sR.raw, defer))
              recordDone(s, 'unchanged')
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
          const [sR, yR] = await Promise.all([opsMod.readPersonalFile(src), io.readVerifiedFile(y)])
          await (!io.snapsEqual(yR.snap, base.sync) && ops.settle(s, true, 'Sync ledger changed'))
          const plan = flt.planLegacySettingsMigration(s, tR.raw, sR.raw, yR.raw, defer)
          if (plan.kind === 'skip') {
            await markDone(s, plan.outcome)
            continue
          }
          if (plan.kind === 'noop') {
            await syncOnly(s, plan.nextRecord)
          } else {
            const op: io.ActiveOp = {
              surface: s,
              kind: plan.kind,
              step: 'target',
              stage: 'armed',
              expectedTarget: base.target,
              expectedSync: base.sync,
              ...(plan.kind === 'delete' ? { validationDecision: 'pending' as const } : {}),
              nextSync: plan.nextRecord
            }
            const reval = async () => {
              const [rS, rY] = await Promise.all([
                opsMod.readPersonalFile(src),
                io.readVerifiedFile(y)
              ])
              return (
                io.snapsEqual(rY.snap, base.sync) &&
                (sR.raw ? Boolean(rS.raw?.equals(sR.raw)) : !rS.raw)
              )
            }
            const next = plan.nextText ? Buffer.from(plan.nextText, 'utf8') : null
            await ops.finishSync(op, await ops.swapSlot(op, 'target', next, reval))
          }
          recordDone(s, plan.outcome)
        } catch (e) {
          fail(s, e)
          if (!session.held() || rec.op !== null) {
            blockRest('Cleanup interrupted')
            break
          }
        }
      }
      const allDone =
        rec.op === null && io.SURFACES.every((s) => rec.surfaces[s] === 'done') && session.held()
      await (allDone && rec.status !== 'done' && ((rec.status = 'done'), save()))
      const res = out(allDone)
      afterRan = true
      await afterCleanup?.(res)
      if (allDone) {
        try {
          await assertLive()
          await opts?.beforeMarker?.()
          await assertLive()
          await io.publishClaudeProfileMarker({
            profile,
            cleanupVersion: paths.CLAUDE_PROFILE_CLEANUP_VERSION,
            expectedHomeIdentity: homeId,
            session,
            retireDir,
            retireDirId
          })
          if ((await io.retireCompletedCleanupTx({ ...ctx, txPath, txFileId })) === 'refused') {
            rep.warnClaudeProfile(
              report,
              'profile',
              io.surfErr('retained-conflict', 'Tx retire refused')
            )
          }
        } catch (e) {
          if (e instanceof rep.ClaudeProfileSurfaceError) {
            rep.warnClaudeProfile(report, 'profile', e)
          } else {
            throw e
          }
        }
      }
      return res
    } catch (e) {
      if (afterRan) {
        throw e
      }
      return await finishWith(blockAll(e))
    } finally {
      await session.close().catch(() => {})
    }
  })
}
