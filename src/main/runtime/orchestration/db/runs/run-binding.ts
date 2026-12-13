import type { RunRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { LEGACY_CONTRACT_VERSION } from '../contract-constants'
import { isEquivalentPaneKey } from '../pane-key-match'
import type { OrchestrationDb } from '../orchestration-db'
import type { OrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { findCallerWorkerDispatches, workerRunBindingRefusal } from './worker-run-binding'
import { repointUnreadRunMail } from './run-coordinator-handover'
import { joinSharedRun } from './shared-run-coordinators'
import { headlessCoordinatorKey } from '../../addressing/headless-coordinator-key'
import {
  mailboxAddressOf,
  runBoundToCoordinator,
  runCoordinatorKey
} from '../../addressing/orchestration-caller-identity'

export function bindRun(
  this: OrchestrationDb,
  params: {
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
  }
): RunRow | undefined {
  const coordinator = {
    terminalHandle: params.coordinatorHandle,
    paneKey: params.coordinatorPaneKey,
    orcaSessionId: params.coordinatorOrcaSessionId ?? null
  }
  // Why: the mailboxes this call actually changed; a call that changed none notifies no one.
  const changed = new Set<string>()
  let movedLegacyMail = false
  let coordinatorBound = false
  const coordinatorSources = new Set<OrcaSessionId>()
  const unbindOtherRuns = () => {
    const unbound = this.unbindOtherRunsForCoordinator(coordinator, params.runId)
    for (const address of unbound) {
      changed.add(address)
    }
    if (unbound.length > 0 && coordinator.orcaSessionId !== null) {
      coordinatorSources.add(coordinator.orcaSessionId)
    }
  }
  const runMailbox = `run:${params.runId}`
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const run = this.getRunRaw(params.runId)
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
    const peerRun = this.getPeerRun(params.runId)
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
    const workerRefusal =
      sameBinding && !run.shared
        ? null
        : workerRunBindingRefusal(this, coordinator, params.runId, {
            takeover: explicitTakeover,
            bind: true
          })
    if (workerRefusal) {
      throw workerRefusal
    }
    if (run.shared) {
      if (params.takeoverLegacy) {
        throw new OrchestrationError(
          'invalid_argument',
          'A shared Run cannot take over legacy work.'
        )
      }
      unbindOtherRuns()
      coordinatorBound = joinSharedRun(this, params.runId, coordinator)
      if (coordinatorBound) {
        changed.add(runMailbox)
      }
    } else {
      const adoption = this.getLegacyAdoption()
      const adoptedRun = adoption?.adopted_run_id === params.runId
      const legacyAuthority = params.legacyCoordinatorAuthority
      const legacyPrincipalId = legacyAuthority?.principalId
      const legacyPrincipal = legacyPrincipalId
        ? this.getLegacyCompatibilityPrincipal(legacyPrincipalId)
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
        ? this.getLegacyCoordinatorPrincipal(params.runId)
        : undefined
      const retainedCoordinatorHandle =
        coordinatorPrincipal?.terminal_handle ??
        run.coordinator_handle ??
        this.getUniqueLegacyCoordinatorHandle(params.runId)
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
        if (findCallerWorkerDispatches(this, coordinator).length > 0) {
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
      unbindOtherRuns()
      for (const address of new Set([
        mailboxAddressOf(runCoordinatorKey(run)),
        mailboxAddressOf(coordinator)
      ])) {
        if (address === null) {
          continue
        }
        const remembered = this.rememberRunCoordinatorHandle(params.runId, address)
        if (
          this.routeAllUnreadDirectMessagesToRunMailbox(params.runId, address) > 0 ||
          remembered
        ) {
          changed.add(runMailbox).add(address)
        }
      }
      if (
        (params.takeoverLegacy && !takeoverAlreadyApplied) ||
        !sameBinding ||
        run.coordinator_handle !== params.coordinatorHandle
      ) {
        if (adoptedRun && (params.takeoverLegacy || !activeLegacyAssignment)) {
          if (
            coordinatorPrincipal?.status === 'committed' &&
            (params.takeoverLegacy ||
              coordinatorPrincipal.terminal_handle !== params.coordinatorHandle ||
              params.coordinatorPaneKey === null ||
              !isEquivalentPaneKey(coordinatorPrincipal.pane_key, params.coordinatorPaneKey))
          ) {
            this.setLegacyCompatibilityPrincipalStatus(coordinatorPrincipal.id, 'revoked')
          }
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
        coordinatorBound =
          coordinator.terminalHandle !== null ||
          coordinator.paneKey !== null ||
          coordinator.orcaSessionId !== null
        this.fenceUnacknowledgedMailboxDeliveries(`run:${params.runId}`)
        if (
          previous.orcaSessionId !== coordinator.orcaSessionId ||
          previous.terminalHandle !== coordinator.terminalHandle
        ) {
          // A pointer the old coordinator was handed points the new one at nothing.
          repointUnreadRunMail(this, params.runId)
        }
        if (params.takeoverLegacy || replacesLegacyCoordinator) {
          this.promoteLegacyCoordinatorMailForTakeover(params.runId, retainedCoordinatorHandle)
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
    }
    if (run.shared || headlessCoordinatorKey(coordinator.terminalHandle ?? '')) {
      // Headless coordinators have no live pane to keep an otherwise settled Run out of retention.
      this.db
        .prepare(
          `UPDATE runs SET updated_at = datetime('now')
           WHERE id = ? AND julianday(updated_at) <= julianday('now', '-1 hour')`
        )
        .run(params.runId)
    }
    this.db.exec('COMMIT')
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
  for (const source of coordinatorSources) {
    this.workerDockSources.invalidate(source)
  }
  if (movedLegacyMail) {
    // Legacy takeover moves mail between handles this call does not enumerate.
    this.crewChanges.notify(new Set(['topology']))
  } else if (changed.size > 0) {
    this.crewChanges.notify(
      Object.assign(new Set(['topology'] as const), { trafficAddresses: changed })
    )
  }
  if (coordinatorBound) {
    this.runCoordinatorBoundListener?.(params.runId)
  }
  return this.getRun(params.runId)
}

export type RunBindingMethods = {
  bindRun: typeof bindRun
}

export function attachRunBinding(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    bindRun
  })
}
