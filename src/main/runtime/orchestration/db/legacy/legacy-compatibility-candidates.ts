import { OrchestrationStore } from '../orchestration-store'
import type {
  DispatchContextRow,
  LegacyCompatibilityPrincipalRow,
  LegacyPrincipalRole
} from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { LEGACY_CONTRACT_VERSION } from '../contract-constants'
import { isEquivalentPaneKey } from '../pane-key-match'
import { DISPATCH_CONTEXT_COLUMN_LIST } from '../row-column-lists'

export class LegacyCandidateStore extends OrchestrationStore {
  resolveLegacyCompatibilityPrincipalByIdentity(params: {
    runId: string
    role: LegacyPrincipalRole
    terminalHandle?: string
    paneKey?: string
  }): LegacyCompatibilityPrincipalRow | undefined {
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

  resolveLegacyWorkerCandidate(params: {
    runId?: string
    terminalHandle?: string
    paneKey?: string
    dispatchId?: string
    taskId?: string
  }): { dispatch: DispatchContextRow } | undefined {
    if (!params.runId || (!params.terminalHandle && !params.paneKey)) {
      return undefined
    }
    const rows = (
      params.dispatchId
        ? [this.orchestration.dispatches.getDispatchContextById(params.dispatchId)].filter(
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
      const target = this.orchestration.dispatches.getDispatchContextById(params.dispatchId)
      if (target?.contract_version === LEGACY_CONTRACT_VERSION) {
        throw new OrchestrationError(
          'legacy_read_only',
          `Dispatch ${params.dispatchId} is retained but this process cannot prove ownership.`
        )
      }
    }
    return rows[0] ? { dispatch: rows[0] } : undefined
  }

  resolveLegacyCoordinatorCandidate(params: {
    runId: string
    terminalHandle?: string
    paneKey?: string
  }): { terminalHandle: string; paneKey: string } | undefined {
    if (!params.terminalHandle || !params.paneKey) {
      return undefined
    }
    const run = this.orchestration.runs.getRunRaw(params.runId)
    const principal = this.orchestration.legacyPrincipals.getLegacyCoordinatorPrincipal(
      params.runId
    )
    if (principal) {
      if (
        principal.status !== 'committed' ||
        principal.terminal_handle !== params.terminalHandle ||
        !isEquivalentPaneKey(principal.pane_key, params.paneKey) ||
        (run?.coordinator_pane_key !== null &&
          (run?.coordinator_handle !== principal.terminal_handle ||
            !isEquivalentPaneKey(run.coordinator_pane_key, principal.pane_key)))
      ) {
        return undefined
      }
      return { terminalHandle: params.terminalHandle, paneKey: params.paneKey }
    }
    // The first current binding durably fences uncommitted legacy processes.
    if (
      !run ||
      run.coordinator_pane_key !== null ||
      this.orchestration.legacyCoordinatorMail.getUniqueLegacyCoordinatorHandle(params.runId) !==
        params.terminalHandle
    ) {
      return undefined
    }
    return { terminalHandle: params.terminalHandle, paneKey: params.paneKey }
  }

  // Keep caller-side fence jurisdiction narrow; widening rejects additional callers.
  isLegacyCoordinatorHandle(runId: string, terminalHandle: string): boolean {
    const principal = this.orchestration.legacyPrincipals.getLegacyCoordinatorPrincipal(runId)
    if (principal) {
      return principal.terminal_handle === terminalHandle
    }
    return (
      this.orchestration.legacyCoordinatorMail.getUniqueLegacyCoordinatorHandle(runId) ===
      terminalHandle
    )
  }

  // After takeover, the replacement coordinator accepts legacy lifecycle mail through its Run binding.
  isLegacyCoordinatorDeliveryTarget(runId: string, terminalHandle: string): boolean {
    if (this.isLegacyCoordinatorHandle(runId, terminalHandle)) {
      return true
    }
    if (this.orchestration.runs.getRunRaw(runId)?.coordinator_handle !== terminalHandle) {
      return false
    }
    // Match the takeover test: a committed principal still routes legacy_direct here, which no reader consumes.
    return (
      this.orchestration.legacyPrincipals.getLegacyCoordinatorPrincipal(runId)?.status !==
      'committed'
    )
  }
}
