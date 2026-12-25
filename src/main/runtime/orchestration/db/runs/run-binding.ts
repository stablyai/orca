import { OrchestrationStore } from '../orchestration-store'
import type { RunRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { LEGACY_CONTRACT_VERSION } from '../contract-constants'
import { isEquivalentPaneKey } from '../pane-key-match'
import type { OrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { findCallerWorkerDispatches, workerRunBindingRefusal } from './worker-run-binding'
import { repointUnreadRunMail } from './run-coordinator-handover'
import { noteRunQuestionTakers } from '../questions/run-question-takers'
import {
  mailboxAddressOf,
  runBoundToCoordinator,
  runCoordinatorKey
} from '../../addressing/orchestration-caller-identity'

export class RunBindingStore extends OrchestrationStore {
  bindRun(params: {
    runId: string
    coordinatorHandle: string | null
    coordinatorPaneKey: string | null
    /** The coordinator's bare Orca session id when it is a structured session; see orca-session-address. */
    coordinatorOrcaSessionId?: OrcaSessionId | null
    takeoverLegacy?: boolean
    legacyCoordinatorAuthority?: {
      runId: string
      principalId: string | null
      terminalHandle: string
      paneKey: string
      consumerGeneration: number
    }
  }): RunRow | undefined {
    const coordinator = {
      terminalHandle: params.coordinatorHandle,
      paneKey: params.coordinatorPaneKey,
      orcaSessionId: params.coordinatorOrcaSessionId ?? null
    }
    // Why: the mailboxes this call actually changed; a call that changed none notifies no one.
    const changed = new Set<string>()
    let movedLegacyMail = false
    let coordinatorBound = false
    let rebound = false
    // Chats whose Other chats rows count workers on the Runs this call rebinds or unbinds.
    const coordinatorSources = new Set<OrcaSessionId>()
    const runMailbox = `run:${params.runId}`
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const run = this.orchestration.runs.getRunRaw(params.runId)
      if (!run || run.legacy === 1) {
        this.db.exec('ROLLBACK')
        return undefined
      }
      const sameBinding = runBoundToCoordinator(run, coordinator)
      const previous = runCoordinatorKey(run)
      if (previous.orcaSessionId !== coordinator.orcaSessionId) {
        for (const source of [previous.orcaSessionId, coordinator.orcaSessionId]) {
          if (source !== null) {
            coordinatorSources.add(source)
          }
        }
      }
      const peerRun = this.orchestration.peerRuns.getPeerRun(params.runId)
      if (peerRun && !sameBinding) {
        // A paired Orca's Run has that Orca as its only consumer; it never binds anything here.
        throw new OrchestrationError(
          'consumer_fenced',
          `Run ${params.runId} is coordinated from ${peerRun.home_label}, which stays its only coordinator. No effects were applied.`,
          { effectsApplied: false }
        )
      }
      const explicitTakeover = params.takeoverLegacy === true
      // Why: before the legacy gate, so a worker never sees its --takeover-legacy recovery command.
      const workerRefusal = sameBinding
        ? null
        : workerRunBindingRefusal(this.orchestration, coordinator, params.runId, {
            takeover: explicitTakeover,
            bind: true
          })
      if (workerRefusal) {
        throw workerRefusal
      }
      const adoption = this.orchestration.legacyPrincipals.getLegacyAdoption()
      const adoptedRun = adoption?.adopted_run_id === params.runId
      const legacyAuthority = params.legacyCoordinatorAuthority
      const legacyPrincipalId = legacyAuthority?.principalId
      const legacyPrincipal = legacyPrincipalId
        ? this.orchestration.legacyPrincipals.getLegacyCompatibilityPrincipal(legacyPrincipalId)
        : undefined
      const provenLegacyBinding = Boolean(
        adoptedRun &&
        legacyAuthority &&
        legacyAuthority.principalId !== null &&
        legacyAuthority.runId === params.runId &&
        legacyAuthority.consumerGeneration === run.consumer_generation &&
        legacyPrincipal?.run_id === params.runId &&
        legacyPrincipal.role === 'coordinator' &&
        legacyPrincipal.status === 'committed' &&
        legacyPrincipal.terminal_handle === legacyAuthority.terminalHandle &&
        isEquivalentPaneKey(legacyPrincipal.pane_key, legacyAuthority.paneKey) &&
        params.coordinatorHandle === legacyAuthority.terminalHandle &&
        params.coordinatorPaneKey !== null &&
        isEquivalentPaneKey(params.coordinatorPaneKey, legacyAuthority.paneKey)
      )
      if (legacyAuthority && !provenLegacyBinding) {
        throw new OrchestrationError(
          'legacy_read_only',
          'This retained legacy coordinator no longer has lifecycle authority. No effects were applied.',
          { effectsApplied: false }
        )
      }
      const activeLegacyAssignment =
        adoptedRun &&
        Boolean(
          this.db
            .prepare(
              `SELECT 1 FROM dispatch_contexts
             WHERE run_id = ? AND contract_version = ?
               AND status IN ('pending', 'dispatched')
             LIMIT 1`
            )
            .get(params.runId, LEGACY_CONTRACT_VERSION)
        )
      const coordinatorPrincipal = adoptedRun
        ? this.orchestration.legacyPrincipals.getLegacyCoordinatorPrincipal(params.runId)
        : undefined
      const retainedCoordinatorHandle =
        (coordinatorPrincipal?.terminal_handle || null) ??
        run.coordinator_handle ??
        this.orchestration.legacyCoordinatorMail.getUniqueLegacyCoordinatorHandle(params.runId)
      const takeoverAlreadyApplied = Boolean(
        params.takeoverLegacy &&
        sameBinding &&
        run.coordinator_handle === params.coordinatorHandle &&
        coordinatorPrincipal?.status !== 'committed'
      )
      const replacesLegacyCoordinator = Boolean(
        adoptedRun &&
        !provenLegacyBinding &&
        retainedCoordinatorHandle &&
        (params.takeoverLegacy ||
          retainedCoordinatorHandle !== params.coordinatorHandle ||
          !sameBinding)
      )
      if (params.takeoverLegacy && !adoptedRun) {
        throw new OrchestrationError(
          'invalid_argument',
          'Legacy takeover is only available for the automatically adopted Run.'
        )
      }
      // Only live legacy work requires takeover attestation; settled work has no competing authority.
      if (
        activeLegacyAssignment &&
        !sameBinding &&
        !provenLegacyBinding &&
        !params.takeoverLegacy
      ) {
        if (findCallerWorkerDispatches(this.orchestration, coordinator).length > 0) {
          throw new OrchestrationError(
            'consumer_fenced',
            `Run ${params.runId} still has active legacy work and this caller cannot bind it. Nothing changed.`,
            { effectsApplied: false }
          )
        }
        throw new OrchestrationError(
          'consumer_fenced',
          'This adopted Run still has live legacy work. Its attested coordinator may rebind it, or a current coordinator may explicitly use run-use --takeover-legacy.',
          {
            effectsApplied: false,
            recoveryCommand: `orca orchestration run-use --id ${params.runId} --takeover-legacy`
          }
        )
      }
      const unbound = this.orchestration.runs.unbindOtherRunsForCoordinator(
        coordinator,
        params.runId
      )
      for (const address of unbound) {
        changed.add(address)
      }
      if (unbound.length > 0 && coordinator.orcaSessionId !== null) {
        coordinatorSources.add(coordinator.orcaSessionId)
      }
      for (const address of new Set([mailboxAddressOf(previous), mailboxAddressOf(coordinator)])) {
        if (address === null) {
          continue
        }
        const remembered = this.orchestration.runCoordinatorMail.rememberRunCoordinatorHandle(
          params.runId,
          address
        )
        if (
          this.orchestration.runCoordinatorMail.routeAllUnreadDirectMessagesToRunMailbox(
            params.runId,
            address
          ) > 0 ||
          remembered
        ) {
          changed.add(runMailbox).add(address)
        }
      }
      const { legacyCoordinatorMail: legacyMail, runCoordinatorMail: coordMail } =
        this.orchestration
      const rememberRetained = () =>
        retainedCoordinatorHandle !== null &&
        coordMail.rememberRunCoordinatorHandle(params.runId, retainedCoordinatorHandle)
      const reconcileLegacy = () =>
        legacyMail.reconcileTakenOverLegacyCoordinatorMail(params.runId, retainedCoordinatorHandle)
      if (
        (params.takeoverLegacy && !takeoverAlreadyApplied) ||
        !sameBinding ||
        run.coordinator_handle !== params.coordinatorHandle
      ) {
        if (
          adoptedRun &&
          (params.takeoverLegacy || !activeLegacyAssignment) &&
          coordinatorPrincipal?.status === 'committed' &&
          (params.takeoverLegacy ||
            coordinatorPrincipal.terminal_handle !== params.coordinatorHandle ||
            params.coordinatorPaneKey === null ||
            !isEquivalentPaneKey(coordinatorPrincipal.pane_key, params.coordinatorPaneKey))
        ) {
          this.orchestration.legacyWorkerCompletions.setLegacyCompatibilityPrincipalStatus(
            coordinatorPrincipal.id,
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
          .run(
            coordinator.terminalHandle,
            coordinator.paneKey,
            coordinator.orcaSessionId,
            params.runId
          )
        changed.add(runMailbox)
        rebound = true
        coordinatorBound =
          coordinator.terminalHandle !== null ||
          coordinator.paneKey !== null ||
          coordinator.orcaSessionId !== null
        this.orchestration.mailboxDeliveries.fenceUnacknowledgedMailboxDeliveries(
          `run:${params.runId}`
        )
        if (
          previous.orcaSessionId !== coordinator.orcaSessionId ||
          previous.terminalHandle !== coordinator.terminalHandle
        ) {
          // A pointer the old coordinator was handed points the new one at nothing.
          repointUnreadRunMail(this.orchestration, params.runId)
        }
        if (params.takeoverLegacy || replacesLegacyCoordinator) {
          rememberRetained()
          reconcileLegacy()
          movedLegacyMail = true
        } else if (adoptedRun && !provenLegacyBinding && reconcileLegacy() > 0) {
          movedLegacyMail = true
        }
      } else if (previous.orcaSessionId !== coordinator.orcaSessionId) {
        // Same consumer: backfill the session id omitted by an older writer.
        changed.add(runMailbox)
        coordinatorBound = coordinator.orcaSessionId !== null
        this.db
          .prepare(
            `UPDATE runs SET coordinator_orca_session_id = ?,
             coordinator_orca_session_id_generation = consumer_generation
           WHERE id = ?`
          )
          .run(coordinator.orcaSessionId, params.runId)
      }
      if (!movedLegacyMail && params.takeoverLegacy && adoptedRun) {
        if (rememberRetained() && retainedCoordinatorHandle !== null) {
          changed.add(runMailbox).add(retainedCoordinatorHandle)
        }
        if (reconcileLegacy() > 0) {
          changed.add(runMailbox)
          movedLegacyMail = true
        }
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    for (const source of coordinatorSources) {
      this.orchestration.workerDockSources.invalidate(source)
    }
    if (movedLegacyMail) {
      // Legacy takeover moves mail between handles this call does not enumerate.
      this.orchestration.crewChanges.notify(new Set(['topology']))
    } else if (changed.size > 0) {
      this.orchestration.crewChanges.notify(
        Object.assign(new Set(['topology'] as const), { trafficAddresses: changed })
      )
    }
    if (rebound) {
      noteRunQuestionTakers(this.orchestration, params.runId)
    }
    if (coordinatorBound) {
      this.orchestration.runCoordinatorBoundListener?.(params.runId)
    }
    return this.orchestration.runs.getRun(params.runId)
  }
}
