import { takeReplacedPaneOwner, type PaneSpawnOperation } from '../pane/pane-spawn-operation'
import { adoptedOutcome, type PtySpawnOutcome } from './spawn-outcome'
import type {
  PtySpawnOperationState,
  PtySpawnExecutionFacts,
  SpawnAdapter
} from './spawn-operation-state'
import { beginPtySpawn, reportPtyPaneAdoption } from './spawn-begin'
import { cancelRegistration } from './spawn-execute-failure'
import { executePtySpawn } from './spawn-execute'
import { prepareSavedPtyResume } from './spawn-resume'
import {
  resolveEarlyPaneKey,
  resolveEarlyPaneSpawnReservationKey
} from '../pane/spawn-pane-coordinates'
import { consumeExitedPaneOperation } from '../pane/adopt-stable'
import { attachOnlyViewOf } from '../pane/attach-only-view'
import {
  pendingRuntimePaneCreatesByOwnerKey,
  rejectPaneSpawnReservation,
  reserveIdlePaneSpawn
} from '../pane/spawn-reservation'
import { restoreProvisionalPtySize } from './spawn-options-assembly'
import { spawnWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { listOfPty } from '../../../runtime/terminal/records/runtime-terminal-state-records'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { releaseStoppedPaneBinding } from '../pane/pane-owner-replacement'
import { LocalPtyProviderChangedError } from '../provider/local-startup-promises'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  admitColdRestoreReattach,
  captureSavedResumeCleanup,
  forgetRefusedResume,
  resumeSpawnRefusal,
  savedResumeRecord,
  savedResumeResult
} from '../host-env/saved-resume-admission'

export function normalizePtySpawnSessionId(sessionId: string | undefined): string | undefined {
  return typeof sessionId === 'string' ? sessionId.trim() || undefined : undefined
}

function retirePreparation<State extends PtySpawnOperationState>(
  adapter: SpawnAdapter<State>,
  reattachId?: string
): void {
  const ctx = adapter.state
  adapter.releasePreparation?.()
  restoreProvisionalPtySize(ctx, { reattachId })
  ctx.finishTerminalInstall()
  ctx.finishTerminalInstall = () => {}
  ctx.releaseWorktreeSpawn?.()
  ctx.releaseWorktreeSpawn = undefined
}

/** One host operation owns preparation, dispatch, settlement and cleanup for every start entry. */
export async function runPtySpawn<State extends PtySpawnOperationState>(
  adapter: SpawnAdapter<State>
): Promise<PtySpawnOutcome> {
  const ctx = adapter.state
  const args = ctx.args
  ctx.preAdoptedStablePane = args.adoptedStablePane ?? null
  ctx.paneSpawnOperation = args.paneSpawnOperation
  // From here this start owns the dead binding: its catch retires it on any failure.
  const keptByCaller = takeReplacedPaneOwner(args.paneSpawnOperation)
  ctx.replacedPaneOwner ??= keptByCaller ?? null
  const replacementKey = adapter.replace ? resolveEarlyPaneSpawnReservationKey(args) : null
  // Keep replacement authority across stopping the previous process.
  if (replacementKey) {
    ctx.paneSpawnReservation = await reserveIdlePaneSpawn(replacementKey)
    ctx.paneSpawnReservationKey = replacementKey
  }
  let prepared = false
  const finish = (outcome: PtySpawnOutcome) => {
    ctx.paneSpawnOperation?.acquisition?.settle(outcome)
    if (outcome.kind === 'registration-exited') {
      adapter.releasePreparation?.()
      adapter.releaseHiddenMark?.()
    }
    adapter.onOutcome?.(outcome)
    return outcome
  }
  const inherit = (adopted: Parameters<typeof adoptedOutcome>[0]) => {
    adapter.adoption?.().validateAttach?.(adopted.result.id)
    const outcome = adoptedOutcome(adopted)
    Object.assign(outcome.result, ctx.deps.runtime?.getTerminalLaunchResult?.(outcome.result.id))
    return finish(outcome)
  }
  const complete = async (operation: PaneSpawnOperation): Promise<PtySpawnOutcome> => {
    ctx.paneSpawnOperation = operation
    ctx.args.paneSpawnOperation = operation
    const runtime = ctx.deps.runtime
    const acquire = runtime?.acquireWorktreeTerminalSpawn
    const dispatch = async (): Promise<PtySpawnExecutionFacts> => {
      ctx.releaseWorktreeSpawn = acquire
        ? await acquire.call(
            runtime,
            spawnWorktreeTarget(
              args.worktreeId && physicalWorkspaceOf(args.worktreeId),
              args.connectionId
            ),
            {
              refuseSleptWorktree: args.refuseSleptWorktree,
              list: listOfPty(args),
              reattachSessionId: ctx.preAdoptedStablePane?.owner.ptyId ?? args.sessionId,
              requireAttachOnly: () => {
                ctx.spawnOptions = { ...ctx.spawnOptions, attachOnly: true }
              }
            }
          )
        : undefined
      const facts = adapter.facts()
      const spawnTarget = spawnWorktreeTarget(args.worktreeId, args.connectionId)
      if (spawnTarget && facts.sessionId) {
        // Bind at reservation time so early provider output routes to the workspace's owner window (D11).
        runtime?.windowOwnership?.bindPty(
          facts.sessionId,
          workspaceIdentityOf(spawnTarget.hostId, spawnTarget.id)
        )
      }
      const chooseFresh = await prepareSavedPtyResume(ctx, facts)
      await executePtySpawn(ctx, facts, chooseFresh)
      return facts
    }
    let facts: PtySpawnExecutionFacts
    try {
      facts = await dispatch()
    } catch (error) {
      if (!(error instanceof LocalPtyProviderChangedError)) {
        throw error
      }
      // Keep the pane reservation and agent launch while rebuilding the provider's spawn options.
      cancelRegistration(ctx)
      retirePreparation(adapter)
      adapter.releaseHiddenMark?.()
      ctx.resumeAdmission = null
      ctx.preparedProvisionalExecutionContext = false
      ctx.deferredStartupPromise = undefined
      await ctx.deps.getLocalPtyStartupPromise(getConnectionExecutionHostId(args.connectionId))
      await adapter.prepare()
      facts = await dispatch()
    }
    if (!ctx.resumeAdmission) {
      ctx.resumeAdmission = await admitColdRestoreReattach(
        runtime,
        ctx.result,
        {
          paneKey: facts.savedResumePaneKey ?? null,
          saved: savedResumeRecord(ctx.deps.store, facts.savedResumePaneKey ?? null)
        },
        ctx.expectedWslDistro
      )
      await captureSavedResumeCleanup(
        runtime,
        ctx.deps.store,
        facts.savedResumePaneKey ?? null,
        ctx.resumeAdmission,
        args.worktreeId
      )
    }
    if (!ctx.result.isReattach) {
      Object.assign(ctx.result, savedResumeResult(ctx.resumeAdmission))
    }
    const outcome = await adapter.commit()
    if (
      outcome.kind === 'committed' ||
      (outcome.kind === 'registration-exited' && adapter.drainsExitedStart)
    ) {
      const refusal = resumeSpawnRefusal(ctx.resumeAdmission)
      forgetRefusedResume(facts.savedResumePaneKey ?? null, refusal)
      if (
        args.worktreeId &&
        facts.savedResumePaneKey &&
        refusal &&
        refusal.verdict !== 'unverifiable'
      ) {
        void runtime
          ?.forgetRefusedSavedResume?.(
            args.worktreeId,
            facts.savedResumePaneKey,
            refusal.refused,
            refusal.sourceRecord
          )
          .catch((error: unknown) => console.warn('[pty] refused resume cleanup failed', error))
      }
      if (!ctx.result.isReattach) {
        runtime?.rememberSavedTerminalLaunchResult?.(outcome.result.id, outcome.result)
      }
    }
    // Read again: a refused launch drops its options with its command.
    const launchSessionOptions = adapter.facts().launchSessionOptions
    if (outcome.kind === 'committed' && !ctx.result.isReattach && launchSessionOptions) {
      runtime?.terminalRunFacts?.noteLaunchSessionOptions(
        ctx.result.id,
        ctx.result.incarnationId ?? null,
        launchSessionOptions
      )
    }
    finish(outcome)
    // Runtime hidden P2 follows the awaited prompt-intent wrapper and never an exited result.
    if (outcome.kind !== 'registration-exited') {
      adapter.onCommitted?.()
    }
    return outcome
  }
  const acquire = async (
    paneKey: string,
    fresh: (operation: PaneSpawnOperation) => Promise<PtySpawnOutcome>
  ) => {
    const pane = parsePaneKey(paneKey)!
    let outcome: PtySpawnOutcome | undefined
    const adopted = await ctx.deps.adoptStablePane({
      ...adapter.adoption?.(),
      deferredStartupPromise: ctx.deferredStartupPromise,
      cols: args.cols,
      rows: args.rows,
      cwd: ctx.cwd,
      worktreeId: args.worktreeId,
      connectionId: args.connectionId,
      ...pane,
      signal: args.signal,
      preAllocatedHandle: adapter.facts().preAllocatedHandle ?? undefined,
      reservation: ctx.paneSpawnReservation ?? undefined,
      stoppedPtyId: adapter.facts().replacedPaneOwner?.ptyId,
      attachOnlyView: attachOnlyViewOf(args),
      spawnFresh: async (operation) => {
        outcome = await fresh(operation)
        return outcome.result
      }
    })
    if (!adopted) {
      return outcome!
    }
    if (prepared) {
      retirePreparation(adapter, adopted.result.id)
    }
    adapter.releaseHiddenMark?.()
    reportPtyPaneAdoption(ctx, adopted)
    return inherit(adopted)
  }
  const fresh = async (operation: PaneSpawnOperation): Promise<PtySpawnOutcome> => {
    if (prepared) {
      retirePreparation(adapter)
    }
    ctx.paneSpawnOperation = operation
    ctx.args.paneSpawnOperation = operation
    const kept = takeReplacedPaneOwner(operation)
    ctx.replacedPaneOwner ??= kept ?? null
    prepared = true
    await adapter.prepare()
    const latePane =
      !resolveEarlyPaneKey(args) && !operation.acquisition ? adapter.facts().paneKey : null
    if (latePane) {
      const pending = ctx.paneSpawnReservationKey
        ? pendingRuntimePaneCreatesByOwnerKey.get(ctx.paneSpawnReservationKey)
        : undefined
      if (pending) {
        await pending.promise
        const pane = parsePaneKey(latePane)!
        if (pending.operation?.acquisition?.reservation.outcome?.kind === 'registration-exited') {
          const adopted = consumeExitedPaneOperation(
            ctx.deps.runtime,
            ctx.deps.store,
            { ...args, ...pane, renderer: adapter.adoption?.().renderer },
            pending.operation
          )
          retirePreparation(adapter, adopted.result.id)
          return inherit(adopted)
        }
      }
      ctx.args = { ...ctx.args, ...parsePaneKey(latePane)! }
      return acquire(latePane, complete)
    }
    return complete(operation)
  }
  try {
    if (adapter.replace) {
      await adapter.replace()
    }
    await adapter.admission
    const early = await beginPtySpawn(ctx, adapter.adoption?.().renderer)
    if (early) {
      return inherit(early)
    }
    if (adapter.adoption?.().completed?.materialized) {
      return await acquire(resolveEarlyPaneKey(args)!, fresh)
    }
    const paneKey = resolveEarlyPaneKey(args)
    return await (paneKey && !ctx.paneSpawnOperation
      ? acquire(paneKey, fresh)
      : fresh(ctx.paneSpawnOperation ?? { mustExist: false }))
  } catch (caught) {
    const error = adapter.onError?.(caught) ?? caught
    adapter.releasePreparation?.()
    adapter.releaseHiddenMark?.()
    cancelRegistration(ctx)
    restoreProvisionalPtySize(ctx)
    if (ctx.replacedPaneOwner) {
      await releaseStoppedPaneBinding(ctx.deps.store, ctx.replacedPaneOwner)
    }
    // Every failure settles the exact reservation so later starts can acquire it.
    rejectPaneSpawnReservation(ctx.paneSpawnReservationKey, ctx.paneSpawnReservation, error)
    throw error
  } finally {
    cancelRegistration(ctx)
    ctx.releaseWorktreeSpawn?.()
    ctx.finishTerminalInstall()
  }
}
