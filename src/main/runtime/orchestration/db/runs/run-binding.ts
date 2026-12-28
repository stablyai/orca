import type { OrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { OrchestrationStore } from '../orchestration-store'
import type { RunRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { LEGACY_CONTRACT_VERSION } from '../contract-constants'
import { findCallerWorkerDispatches, workerRunBindingRefusal } from './worker-run-binding'
import { repointUnreadRunMail } from './run-coordinator-handover'
import { joinSharedRun } from './shared-run-coordinators'
import { refreshPaneLessRunActivity } from '../maintenance/settled-run-retention'
import { headlessCoordinatorKey } from '../../addressing/headless-coordinator-key'
import { noteRunQuestionTakers } from '../questions/run-question-takers'
import {
  runBoundToCoordinator,
  type OrchestrationCoordinatorKey
} from '../../addressing/orchestration-caller-identity'
import {
  legacyTakeoverRefusal,
  planRunBinding,
  provesLegacyCoordinator,
  type LegacyCoordinatorAuthority,
  type RunBindingFacts,
  type RunBindingPlan,
  type RunBindingUpdate
} from './run-binding-plan'

type RunBindingRequest = {
  runId: string
  coordinatorHandle: string | null
  coordinatorPaneKey: string | null
  /** The coordinator's bare Orca session id when it is a structured session; see orca-session-address. */
  coordinatorOrcaSessionId?: OrcaSessionId | null
  takeoverLegacy?: boolean
  legacyCoordinatorAuthority?: LegacyCoordinatorAuthority
}

/** What a committed binding changed, for the listeners told after it. */
type RunBindingEffects = {
  /** The mailboxes this call actually changed; a call that changed none notifies no one. */
  changedMailboxes: ReadonlySet<string>
  /** Chats whose Other chats rows count workers on the Runs this call rebound or unbound. */
  sessions: ReadonlySet<OrcaSessionId>
  rebound: boolean
  movedLegacyMail: boolean
  bindsCoordinator: boolean
}

export class RunBindingStore extends OrchestrationStore {
  bindRun(params: RunBindingRequest): RunRow | undefined {
    const coordinator: OrchestrationCoordinatorKey = {
      terminalHandle: params.coordinatorHandle,
      paneKey: params.coordinatorPaneKey,
      orcaSessionId: params.coordinatorOrcaSessionId ?? null
    }
    let effects: RunBindingEffects
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const run = this.orchestration.runs.getRunRaw(params.runId)
      if (!run || run.legacy === 1) {
        this.db.exec('ROLLBACK')
        return undefined
      }
      this.refuseUnrelatedCaller(run, coordinator, params.takeoverLegacy === true)
      effects = run.shared
        ? this.joinSharedBinding(run.id, coordinator, params.takeoverLegacy === true)
        : this.bindSoleCoordinator(run, coordinator, params)
      if (run.shared || headlessCoordinatorKey(coordinator.terminalHandle ?? '')) {
        refreshPaneLessRunActivity(this.orchestration, run.id)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.announceBinding(params.runId, effects)
    return this.orchestration.runs.getRun(params.runId)
  }

  private bindSoleCoordinator(
    run: RunRow,
    coordinator: OrchestrationCoordinatorKey,
    params: RunBindingRequest
  ): RunBindingEffects {
    const facts = this.readBindingFactsOrRefuse(run, coordinator, params)
    const refusal = legacyTakeoverRefusal(
      facts,
      () => findCallerWorkerDispatches(this.orchestration, coordinator).length > 0
    )
    if (refusal) {
      throw refusal
    }
    return this.applyBinding(run.id, coordinator, planRunBinding(facts))
  }

  /** Joining a shared Run keeps its other coordinators, its generation and their deliveries. */
  private joinSharedBinding(
    runId: string,
    coordinator: OrchestrationCoordinatorKey,
    takeoverLegacy: boolean
  ): RunBindingEffects {
    if (takeoverLegacy) {
      throw new OrchestrationError('invalid_argument', 'A shared Run cannot take over legacy work.')
    }
    const unbound = this.orchestration.runs.unbindOtherRunsForCoordinator(coordinator, runId)
    const joined = joinSharedRun(this.orchestration, runId, coordinator)
    return {
      changedMailboxes: new Set(joined ? [...unbound, `run:${runId}`] : unbound),
      sessions: new Set(
        coordinator.orcaSessionId !== null && (joined || unbound.length > 0)
          ? [coordinator.orcaSessionId]
          : []
      ),
      rebound: false,
      movedLegacyMail: false,
      bindsCoordinator: joined
    }
  }

  /** Refuses a caller who may never coordinate this Run; `legacyTakeoverRefusal` judges the rest. */
  private refuseUnrelatedCaller(
    run: RunRow,
    coordinator: OrchestrationCoordinatorKey,
    takeoverLegacy: boolean
  ): void {
    const sameBinding = runBoundToCoordinator(run, coordinator)
    const peerRun = this.orchestration.peerRuns.getPeerRun(run.id)
    if (peerRun && !sameBinding) {
      // A paired Orca's Run has that Orca as its only consumer; it never binds anything here.
      throw new OrchestrationError(
        'consumer_fenced',
        `Run ${run.id} is coordinated from ${peerRun.home_label}, which stays its only coordinator. No effects were applied.`,
        { effectsApplied: false }
      )
    }
    // Why: before the legacy gate, so a worker never sees its --takeover-legacy recovery command.
    const workerRefusal =
      sameBinding && !run.shared
        ? null
        : workerRunBindingRefusal(this.orchestration, coordinator, run.id, {
            takeover: takeoverLegacy,
            bind: true
          })
    if (workerRefusal) {
      throw workerRefusal
    }
  }

  private readBindingFactsOrRefuse(
    run: RunRow,
    coordinator: OrchestrationCoordinatorKey,
    params: RunBindingRequest
  ): RunBindingFacts {
    const { legacyPrincipals, legacyCoordinatorMail } = this.orchestration
    const adopted = legacyPrincipals.getLegacyAdoption()?.adopted_run_id === run.id
    const authority = params.legacyCoordinatorAuthority
    const claimedPrincipal = authority?.principalId
      ? legacyPrincipals.getLegacyCompatibilityPrincipal(authority.principalId)
      : undefined
    const provenLegacyCoordinator =
      adopted &&
      authority !== undefined &&
      provesLegacyCoordinator(run, coordinator, authority, claimedPrincipal)
    if (authority && !provenLegacyCoordinator) {
      throw new OrchestrationError(
        'legacy_read_only',
        'This retained legacy coordinator no longer has lifecycle authority. No effects were applied.',
        { effectsApplied: false }
      )
    }
    const hasActiveLegacyWork = adopted && this.hasActiveLegacyDispatch(run.id)
    const legacyPrincipal = adopted
      ? legacyPrincipals.getLegacyCoordinatorPrincipal(run.id)
      : undefined
    return {
      run,
      coordinator,
      sameBinding: runBoundToCoordinator(run, coordinator),
      takeoverLegacy: params.takeoverLegacy === true,
      adopted,
      provenLegacyCoordinator,
      hasActiveLegacyWork,
      legacyPrincipal,
      legacyCoordinatorHandle:
        legacyPrincipal?.terminal_handle ??
        run.coordinator_handle ??
        legacyCoordinatorMail.getUniqueLegacyCoordinatorHandle(run.id)
    }
  }

  private hasActiveLegacyDispatch(runId: string): boolean {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM dispatch_contexts
             WHERE run_id = ? AND contract_version = ?
               AND status IN ('pending', 'dispatched')
             LIMIT 1`
        )
        .get(runId, LEGACY_CONTRACT_VERSION)
    )
  }

  private applyBinding(
    runId: string,
    coordinator: OrchestrationCoordinatorKey,
    { coordinatorAddresses, affectedSessions, update, bindsCoordinator }: RunBindingPlan
  ): RunBindingEffects {
    const { runs, runCoordinatorMail } = this.orchestration
    const runMailbox = `run:${runId}`
    const unbound = runs.unbindOtherRunsForCoordinator(coordinator, runId)
    const changedMailboxes = new Set(unbound)
    const sessions = new Set(affectedSessions)
    if (unbound.length > 0 && coordinator.orcaSessionId !== null) {
      sessions.add(coordinator.orcaSessionId)
    }
    for (const address of coordinatorAddresses) {
      const remembered = runCoordinatorMail.rememberRunCoordinatorHandle(runId, address)
      const routed = runCoordinatorMail.routeAllUnreadDirectMessagesToRunMailbox(runId, address)
      if (routed > 0 || remembered) {
        changedMailboxes.add(runMailbox).add(address)
      }
    }
    if (update.kind === 'rebind') {
      this.rebind(runId, coordinator, update)
    } else if (update.kind === 'record-session') {
      this.db
        .prepare(
          `UPDATE runs SET coordinator_orca_session_id = ?,
             coordinator_orca_session_id_generation = consumer_generation
           WHERE id = ?`
        )
        .run(coordinator.orcaSessionId, runId)
    }
    if (update.kind !== 'none') {
      changedMailboxes.add(runMailbox)
    }
    return {
      changedMailboxes,
      sessions,
      rebound: update.kind === 'rebind',
      movedLegacyMail: update.kind === 'rebind' && update.legacyMailTakeover !== null,
      bindsCoordinator
    }
  }

  private rebind(
    runId: string,
    coordinator: OrchestrationCoordinatorKey,
    update: Extract<RunBindingUpdate, { kind: 'rebind' }>
  ): void {
    if (update.revokedPrincipalId !== null) {
      this.orchestration.legacyWorkerCompletions.setLegacyCompatibilityPrincipalStatus(
        update.revokedPrincipalId,
        'revoked'
      )
    }
    this.db
      .prepare(
        `UPDATE runs
           SET coordinator_handle = ?, coordinator_pane_key = ?, coordinator_orca_session_id = ?,
               coordinator_orca_session_id_generation = consumer_generation + 1,
               consumer_generation = consumer_generation + 1,
               updated_at = datetime('now')
           WHERE id = ?`
      )
      .run(coordinator.terminalHandle, coordinator.paneKey, coordinator.orcaSessionId, runId)
    this.orchestration.mailboxDeliveries.fenceUnacknowledgedMailboxDeliveries(`run:${runId}`)
    if (update.repointsUnreadMail) {
      // A pointer the old coordinator was handed points the new one at nothing.
      repointUnreadRunMail(this.orchestration, runId)
    }
    if (update.legacyMailTakeover) {
      this.orchestration.legacyCoordinatorMail.promoteLegacyCoordinatorMailForTakeover(
        runId,
        update.legacyMailTakeover.from
      )
    }
  }

  private announceBinding(runId: string, effects: RunBindingEffects): void {
    const { workerDockSources, crewChanges } = this.orchestration
    for (const session of effects.sessions) {
      workerDockSources.invalidate(session)
    }
    if (effects.movedLegacyMail) {
      // Legacy takeover moves mail between handles this call does not enumerate.
      crewChanges.notify(new Set(['topology']))
    } else if (effects.changedMailboxes.size > 0) {
      crewChanges.notify(
        Object.assign(new Set(['topology'] as const), {
          trafficAddresses: effects.changedMailboxes
        })
      )
    }
    if (effects.rebound) {
      noteRunQuestionTakers(this.orchestration, runId)
    }
    if (effects.bindsCoordinator) {
      this.orchestration.runCoordinatorBoundListener?.(runId)
    }
  }
}
