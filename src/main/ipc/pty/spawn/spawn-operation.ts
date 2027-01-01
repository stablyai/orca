import { terminalRefused } from './spawn-account'
import { DataAccountError } from '#shared/agent-launch/environment/managed-data-account-resume'
import { track } from '../../../telemetry/client'
import * as hooks from '../../../agent-hooks/installation/managed-agent-hook-status-report'
import { takeReplacedPaneOwner, type PaneSpawnOperation } from '../pane/pane-spawn-operation'
import { adoptedOutcome, type PtySpawnOutcome } from './spawn-outcome'
import type {
  PtySpawnOperationState,
  PtySpawnExecutionFacts,
  SpawnAdapter
} from './spawn-operation-state'
import { dispatchPtySpawn } from './spawn-dispatch'
import { beginPtySpawn, reportPtyPaneAdoption } from './spawn-begin'
import { cancelRegistration } from './spawn-execute-failure'
import {
  resolveEarlyPaneKey,
  resolveEarlyPaneSpawnReservationKey
} from '../pane/spawn-pane-coordinates'
import { consumeExitedPaneOperation } from '../pane/adopt-stable'
import { attachOnlyViewOf } from '../../../pty/delivery/attach-only-view'
import {
  pendingRuntimePaneCreatesByOwnerKey,
  rejectPaneSpawnReservation,
  reserveIdlePaneSpawn
} from '../pane/spawn-reservation'
import { restoreProvisionalPtySize } from '../../../pty/delivery/spawn-size-seed'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { forgetSwapAccount, releaseBindingOfFailedStart } from '../pane/pane-owner-replacement'
import { LocalPtyProviderChangedError } from '../provider/local-startup-promises'
import { getConnectionExecutionHostId } from '#shared/execution-host/execution-host'
import {
  admitColdRestoreReattach,
  captureSavedResumeCleanup,
  forgetRefusedResume,
  resumeSpawnRefusal,
  savedResumeResult
} from '../../../pty/host-env/saved-resume-admission'
import { savedResumeRecord } from '../../../pty/host-env/saved-resume-record'
import { PtyStartMetMoveError } from '../../../pty/host-env/spawn-cwd'
import { trackPtyStart } from '../../../pty/spawn/pty-starts-in-progress'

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

const reportedAccountRefusals = new Set<string>()

/** One host operation owns preparation, dispatch, settlement and cleanup for every start entry. */
export async function runPtySpawn<State extends PtySpawnOperationState>(
  adapter: SpawnAdapter<State>
): Promise<PtySpawnOutcome> {
  const endStart = trackPtyStart(adapter.state.args)
  try {
    return await runTrackedPtySpawn(adapter)
  } catch (error) {
    if (error instanceof DataAccountError) {
      const { args, effectiveSessionAppId } = adapter.state
      const key = resolveEarlyPaneKey(args) ?? args.preAllocatedHandle ?? effectiveSessionAppId
      if (key && !reportedAccountRefusals.has(key)) {
        reportedAccountRefusals.add(key)
        const agent = args.launchAgent === 'opencode2' ? 'opencode2' : error.provider
        track('terminal_account_refused', { agent, reason: error.reason })
      }
    }
    throw error
  } finally {
    endStart()
  }
}

async function runTrackedPtySpawn<State extends PtySpawnOperationState>(
  adapter: SpawnAdapter<State>
): Promise<PtySpawnOutcome> {
  const ctx = adapter.state
  const args = ctx.args
  ctx.preAdoptedStablePane = args.adoptedStablePane ?? null
  ctx.paneSpawnOperation = args.paneSpawnOperation
  // From here this start owns the dead binding: its catch retires it once anything may have run.
  const keptByCaller = takeReplacedPaneOwner(args.paneSpawnOperation)
  ctx.replacedPaneOwner ??= keptByCaller ?? null
  const replacementKey = adapter.replace ? resolveEarlyPaneSpawnReservationKey(args) : null
  // Keep replacement authority across stopping the previous process.
  if (replacementKey) {
    ctx.paneSpawnReservation = await reserveIdlePaneSpawn(replacementKey)
    ctx.paneSpawnReservationKey = replacementKey
  }
  let plugins: hooks.PluginPreparation
  const prepare = () => {
    plugins = { files: {} }
    return hooks.preparingPlugins.run(plugins, () => adapter.prepare())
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
    Object.assign(
      outcome.result,
      ctx.deps.runtime?.parts.launches.getTerminalLaunchResult(outcome.result.id)
    )
    return finish(outcome)
  }
  const complete = async (operation: PaneSpawnOperation): Promise<PtySpawnOutcome> => {
    ctx.paneSpawnOperation = operation
    ctx.args.paneSpawnOperation = operation
    const runtime = ctx.deps.runtime
    let facts: PtySpawnExecutionFacts
    let providerChanged = false
    for (;;) {
      try {
        facts = await dispatchPtySpawn(adapter)
        break
      } catch (error) {
        const metMove = error instanceof PtyStartMetMoveError
        if (!metMove && (providerChanged || !(error instanceof LocalPtyProviderChangedError))) {
          throw error
        }
        providerChanged ||= !metMove
      }
      // Keep the pane reservation and agent launch while rebuilding the provider's spawn options.
      // Preparing again waits for the move that took the workspace, and refuses once it committed.
      cancelRegistration(ctx)
      retirePreparation(adapter)
      adapter.releaseHiddenMark?.()
      ctx.resumeAdmission = null
      ctx.providerReached = undefined
      ctx.startAdmission = undefined
      ctx.preparedProvisionalExecutionContext = false
      ctx.deferredStartupPromise = undefined
      await ctx.deps.getLocalPtyStartupPromise(getConnectionExecutionHostId(args.connectionId))
      await prepare()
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
        runtime?.parts.agents,
        runtime?.parts.resume,
        ctx.deps.store,
        facts.savedResumePaneKey ?? null,
        ctx.resumeAdmission,
        args.worktreeId
      )
    }
    if (!ctx.result.isReattach) {
      Object.assign(ctx.result, savedResumeResult(ctx.resumeAdmission))
    }
    const replaced = ctx.replacedPaneOwner
    const outcome = await adapter.commit()
    forgetSwapAccount(replaced)
    const refusal = resumeSpawnRefusal(ctx.resumeAdmission)
    if (outcome.kind === 'registration-exited' || ctx.result.isReattach || refusal) {
      ctx.movedResumeClaim?.settleFailure(false)
    } else {
      ctx.movedResumeClaim?.bind(ctx.result.id)
    }
    if (
      outcome.kind === 'committed' ||
      (outcome.kind === 'registration-exited' && adapter.drainsExitedStart)
    ) {
      forgetRefusedResume(facts.savedResumePaneKey ?? null, refusal)
      if (
        args.worktreeId &&
        facts.savedResumePaneKey &&
        refusal &&
        refusal.verdict !== 'unverifiable'
      ) {
        void runtime?.parts.resume
          .forgetRefusedSavedResume(
            args.worktreeId,
            facts.savedResumePaneKey,
            refusal.refused,
            refusal.sourceRecord
          )
          .catch((error: unknown) => console.warn('[pty] refused resume cleanup failed', error))
      }
      if (!ctx.result.isReattach) {
        runtime?.parts.launches.rememberSavedTerminalLaunchResult(outcome.result.id, outcome.result)
      }
    }
    // Read again: a refused launch drops its options with its command.
    const launchSessionOptions = adapter.facts().launchSessionOptions
    if (outcome.kind === 'committed' && !ctx.result.isReattach && launchSessionOptions) {
      runtime?.parts.records.terminalRunFacts.noteLaunchSessionOptions(
        ctx.result.id,
        ctx.result.incarnationId ?? null,
        launchSessionOptions
      )
    }
    finish(outcome)
    if (outcome.kind === 'committed' && !ctx.result.isReattach) {
      plugins.publish?.(ctx.result.id)
    }
    // After the commit: hidden-terminal delivery needs the PTY's owner recorded. Never for a process that already exited.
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
    await prepare()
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
    terminalRefused(args, caught)
    const error = adapter.onError?.(caught) ?? caught
    ctx.movedResumeClaim?.settleFailure(ctx.providerSpawnRequested === true, error)
    adapter.releasePreparation?.()
    adapter.releaseHiddenMark?.()
    cancelRegistration(ctx)
    restoreProvisionalPtySize(ctx)
    if (ctx.replacedPaneOwner) {
      await releaseBindingOfFailedStart(ctx.deps.store, ctx.replacedPaneOwner, {
        providerReached: ctx.providerReached === true,
        error
      })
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
