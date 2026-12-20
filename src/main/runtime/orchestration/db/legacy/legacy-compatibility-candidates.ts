import type {
  DispatchContextRow,
  LegacyCompatibilityPrincipalRow,
  LegacyPrincipalRole
} from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { LEGACY_CONTRACT_VERSION } from '../contract-constants'
import { isEquivalentPaneKey } from '../pane-key-match'
import type { OrchestrationDb } from '../orchestration-db'
import {
  hasRunBindingKey,
  mailboxAddressOf,
  runCoordinatorKey
} from '../../addressing/orchestration-caller-identity'
import { DISPATCH_CONTEXT_COLUMN_LIST } from '../row-column-lists'
import {
  activeDelegatedDispatchOwnsAddressSql,
  activeDispatchOwnsAddressSql,
  workerSeatGrabSql
} from '../runs/run-coordinator-mail-routing'

export function resolveLegacyCompatibilityPrincipalByIdentity(
  this: OrchestrationDb,
  params: {
    runId: string
    role: LegacyPrincipalRole
    terminalHandle?: string
    paneKey?: string
  }
): LegacyCompatibilityPrincipalRow | undefined {
  if (!params.terminalHandle && !params.paneKey) {
    return undefined
  }
  const rows = (
    this.db
      .prepare(
        `SELECT * FROM legacy_compatibility_principals
         WHERE run_id = ? AND role = ? AND status IN ('committed', 'settled')
         ORDER BY rowid`
      )
      .all(params.runId, params.role) as LegacyCompatibilityPrincipalRow[]
  ).filter((principal) =>
    params.paneKey
      ? isEquivalentPaneKey(principal.pane_key, params.paneKey)
      : principal.terminal_handle === params.terminalHandle
  )
  if (rows.length > 1) {
    throw new OrchestrationError(
      'operation_unknown',
      'Multiple legacy principals match this process identity.'
    )
  }
  return rows[0]
}

export function resolveLegacyWorkerCandidate(
  this: OrchestrationDb,
  params: {
    runId?: string
    terminalHandle?: string
    paneKey?: string
    dispatchId?: string
    taskId?: string
  }
): { dispatch: DispatchContextRow } | undefined {
  if (!params.runId || (!params.terminalHandle && !params.paneKey)) {
    return undefined
  }
  const rows = (
    params.dispatchId
      ? [this.getDispatchContextById(params.dispatchId)].filter(
          (row): row is DispatchContextRow => row !== undefined
        )
      : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The existing complete Dispatch projection is pinned to this table's schema by row-column-lists.test.ts.
        (this.db
          .prepare(
            `SELECT ${DISPATCH_CONTEXT_COLUMN_LIST} FROM dispatch_contexts
             WHERE run_id = ? AND contract_version = ?
               AND status IN ('pending', 'dispatched')
             ORDER BY rowid`
          )
          .all(params.runId, LEGACY_CONTRACT_VERSION) as DispatchContextRow[])
  ).filter(
    (dispatch) =>
      dispatch.run_id === params.runId &&
      dispatch.contract_version === LEGACY_CONTRACT_VERSION &&
      (!params.taskId || dispatch.task_id === params.taskId) &&
      (params.paneKey
        ? Boolean(
            dispatch.assignee_pane_key &&
            isEquivalentPaneKey(dispatch.assignee_pane_key, params.paneKey)
          )
        : dispatch.assignee_handle === params.terminalHandle)
  )
  if (rows.length > 1) {
    throw new OrchestrationError(
      'operation_unknown',
      'Multiple active legacy Dispatches match this process identity.'
    )
  }
  if (params.dispatchId && rows.length === 0) {
    const target = this.getDispatchContextById(params.dispatchId)
    if (target?.contract_version === LEGACY_CONTRACT_VERSION) {
      throw new OrchestrationError(
        'legacy_read_only',
        `Dispatch ${params.dispatchId} is retained but this process cannot prove ownership.`
      )
    }
  }
  return rows[0] ? { dispatch: rows[0] } : undefined
}

export function resolveLegacyCoordinatorCandidate(
  this: OrchestrationDb,
  params: {
    runId: string
    terminalHandle?: string
    paneKey?: string
  }
): { terminalHandle: string; paneKey: string } | undefined {
  if (!params.terminalHandle || !params.paneKey) {
    return undefined
  }
  const run = this.getRunRaw(params.runId)
  const principal = this.getLegacyCoordinatorPrincipal(params.runId)
  if (principal) {
    const bound = run ? hasRunBindingKey(runCoordinatorKey(run)) : false
    if (
      principal.status !== 'committed' ||
      principal.terminal_handle !== params.terminalHandle ||
      !isEquivalentPaneKey(principal.pane_key, params.paneKey) ||
      (bound &&
        (run?.coordinator_pane_key === null ||
          run?.coordinator_handle !== principal.terminal_handle ||
          !isEquivalentPaneKey(run.coordinator_pane_key, principal.pane_key)))
    ) {
      return undefined
    }
    return { terminalHandle: params.terminalHandle, paneKey: params.paneKey }
  }
  // The first current binding durably fences uncommitted legacy processes, even after a later unbind.
  if (
    !run ||
    run.consumer_generation > 0 ||
    hasRunBindingKey(runCoordinatorKey(run)) ||
    this.getUniqueLegacyCoordinatorHandle(params.runId) !== params.terminalHandle
  ) {
    return undefined
  }
  return { terminalHandle: params.terminalHandle, paneKey: params.paneKey }
}

// Keep caller-side fence jurisdiction narrow; widening rejects additional callers.
export function isLegacyCoordinatorHandle(
  this: OrchestrationDb,
  runId: string,
  terminalHandle: string
): boolean {
  const principal = this.getLegacyCoordinatorPrincipal(runId)
  if (principal) {
    return principal.terminal_handle === terminalHandle
  }
  return this.getUniqueLegacyCoordinatorHandle(runId) === terminalHandle
}

// After takeover, the replacement coordinator accepts legacy lifecycle mail through its Run binding.
export function isLegacyCoordinatorDeliveryTarget(
  this: OrchestrationDb,
  runId: string,
  terminalHandle: string
): boolean {
  const run = this.getRunRaw(runId)
  const principal = this.getLegacyCoordinatorPrincipal(runId)
  const isCurrentBoundCoordinator =
    run !== undefined &&
    principal?.status !== 'committed' &&
    mailboxAddressOf(runCoordinatorKey(run)) === terminalHandle
  const activeOwnerSql = isCurrentBoundCoordinator
    ? activeDelegatedDispatchOwnsAddressSql('?', '?')
    : activeDispatchOwnsAddressSql('?', '?')
  if (
    this.db.prepare(`SELECT 1 WHERE ${activeOwnerSql}`).get(runId, terminalHandle, terminalHandle)
  ) {
    return false
  }
  if (this.isLegacyCoordinatorHandle(runId, terminalHandle)) {
    return true
  }
  // Match the takeover test: a committed principal still routes legacy_direct here, which no reader consumes.
  if (!run || principal?.status === 'committed') {
    return false
  }
  if (isCurrentBoundCoordinator) {
    return true
  }
  if (run.consumer_generation === 0 && !hasRunBindingKey(runCoordinatorKey(run))) {
    return false
  }
  return Boolean(
    this.db
      .prepare(
        `SELECT 1 FROM run_coordinator_handles AS alias
         WHERE alias.run_id = ? AND alias.terminal_handle = ?
           AND NOT ${workerSeatGrabSql('alias')}
           AND NOT ${activeDispatchOwnsAddressSql('alias.run_id', 'alias.terminal_handle')}
         LIMIT 1`
      )
      .get(runId, terminalHandle)
  )
}

export type LegacyCompatibilityCandidatesMethods = {
  resolveLegacyCompatibilityPrincipalByIdentity: typeof resolveLegacyCompatibilityPrincipalByIdentity
  resolveLegacyWorkerCandidate: typeof resolveLegacyWorkerCandidate
  resolveLegacyCoordinatorCandidate: typeof resolveLegacyCoordinatorCandidate
  isLegacyCoordinatorHandle: typeof isLegacyCoordinatorHandle
  isLegacyCoordinatorDeliveryTarget: typeof isLegacyCoordinatorDeliveryTarget
}

export function attachLegacyCompatibilityCandidates(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    resolveLegacyCompatibilityPrincipalByIdentity,
    resolveLegacyWorkerCandidate,
    resolveLegacyCoordinatorCandidate,
    isLegacyCoordinatorHandle,
    isLegacyCoordinatorDeliveryTarget
  })
}
