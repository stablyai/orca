import type Database from '../../../../sqlite/sync-database'
import { OrchestrationStore } from '../orchestration-store'
import type {
  LegacyAdoptionRow,
  LegacyCompatibilityPrincipalRow,
  LegacyPrincipalRole
} from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { ORCHESTRATION_LEGACY_RUN_ID as LEGACY_RUN_ID } from '../../../../../shared/orchestration/orchestration-rpc-contract'
import { LEGACY_CONTRACT_VERSION } from '../contract-constants'
import { generateId } from '../generated-id'
import { LEGACY_ADOPTION_COLUMN_LIST } from '../row-column-lists'

type LegacyPrincipalCommit = {
  runId: string
  dispatchId?: string
  role: LegacyPrincipalRole
  hostScope: string
  terminalHandle: string
  paneKey: string
  launchTokenHash: string
  processIncarnation?: string
}

/** Readable by a bare connection: schema preparation runs pre-v21 migrations without an OrchestrationDb. */
export function getLegacyAdoption(db: Database.Database): LegacyAdoptionRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list names every column of the row type, and a missing one fails compilation.
  return db
    .prepare(`SELECT ${LEGACY_ADOPTION_COLUMN_LIST} FROM legacy_adoptions WHERE source_run_id = ?`)
    .get(LEGACY_RUN_ID) as LegacyAdoptionRow | undefined
}

export function getLegacyCoordinatorPrincipal(
  db: Database.Database,
  runId: string
): LegacyCompatibilityPrincipalRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: legacy_compatibility_principals columns match LegacyCompatibilityPrincipalRow.
  return db
    .prepare(
      `SELECT * FROM legacy_compatibility_principals
       WHERE run_id = ? AND role = 'coordinator'`
    )
    .get(runId) as LegacyCompatibilityPrincipalRow | undefined
}

export class LegacyPrincipalStore extends OrchestrationStore {
  getLegacyAdoption(): LegacyAdoptionRow | undefined {
    return getLegacyAdoption(this.db)
  }

  commitLegacyCompatibilityPrincipal(params: LegacyPrincipalCommit): {
    principal: LegacyCompatibilityPrincipalRow
    duplicate: boolean
  } {
    const result = this.commitPrincipal(params)
    if (!result.duplicate) {
      this.orchestration.crewChanges.notify(new Set(['topology']))
    }
    return result
  }

  private commitPrincipal(params: LegacyPrincipalCommit): {
    principal: LegacyCompatibilityPrincipalRow
    duplicate: boolean
  } {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const adoption = this.getLegacyAdoption()
      if (!adoption || adoption.adopted_run_id !== params.runId) {
        throw new OrchestrationError(
          'request_mismatch',
          `Run ${params.runId} is not the adopted legacy Run.`
        )
      }
      const dispatchId = params.role === 'worker' ? (params.dispatchId ?? null) : null
      let initialStatus: 'committed' | 'settled' = 'committed'
      if (params.role === 'worker') {
        const dispatch = dispatchId
          ? this.orchestration.dispatches.getDispatchContextById(dispatchId)
          : undefined
        if (
          !dispatch ||
          dispatch.run_id !== params.runId ||
          dispatch.contract_version !== LEGACY_CONTRACT_VERSION
        ) {
          throw new OrchestrationError(
            'request_mismatch',
            `Dispatch ${dispatchId ?? '(missing)'} is not a legacy attempt in this Run.`
          )
        }
        initialStatus = ['pending', 'dispatched'].includes(dispatch.status)
          ? 'committed'
          : 'settled'
      } else if (params.dispatchId) {
        throw new OrchestrationError(
          'request_mismatch',
          'A coordinator compatibility principal cannot name a Dispatch.'
        )
      }

      const existing = this.db
        .prepare(
          `SELECT * FROM legacy_compatibility_principals
         WHERE role = ? AND run_id = ? AND dispatch_id IS ?`
        )
        .get(params.role, params.runId, dispatchId) as LegacyCompatibilityPrincipalRow | undefined
      if (existing) {
        const same =
          existing.host_scope === params.hostScope &&
          existing.terminal_handle === params.terminalHandle &&
          existing.pane_key === params.paneKey &&
          existing.launch_token_hash === params.launchTokenHash &&
          existing.process_incarnation === (params.processIncarnation ?? null)
        if (!same) {
          throw new OrchestrationError(
            'request_mismatch',
            `The ${params.role} compatibility principal is already committed to different proof.`
          )
        }
        if (existing.status === 'revoked') {
          throw new OrchestrationError(
            'legacy_read_only',
            `The ${params.role} compatibility principal has been revoked. No effects were applied.`,
            { effectsApplied: false }
          )
        }
        this.db.exec('COMMIT')
        return { principal: existing, duplicate: true }
      }
      if (
        params.role === 'coordinator' &&
        !this.orchestration.legacyCandidates.resolveLegacyCoordinatorCandidate({
          runId: params.runId,
          terminalHandle: params.terminalHandle,
          paneKey: params.paneKey
        })
      ) {
        throw new OrchestrationError(
          'legacy_read_only',
          'This retained legacy coordinator no longer has lifecycle authority. No effects were applied.',
          { effectsApplied: false }
        )
      }

      const id = generateId('legacy_principal')
      this.db
        .prepare(
          `INSERT INTO legacy_compatibility_principals (
           id, run_id, dispatch_id, role, host_scope, terminal_handle,
           pane_key, launch_token_hash, process_incarnation, status
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          params.runId,
          dispatchId,
          params.role,
          params.hostScope,
          params.terminalHandle,
          params.paneKey,
          params.launchTokenHash,
          params.processIncarnation ?? null,
          initialStatus
        )
      const principal = this.getLegacyCompatibilityPrincipal(id) as LegacyCompatibilityPrincipalRow
      if (principal.status === 'committed') {
        this.orchestration.legacyRecovery.initializeLegacyRecoveryCohort(principal)
      }
      this.db.exec('COMMIT')
      return { principal, duplicate: false }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  getLegacyCompatibilityPrincipal(id: string): LegacyCompatibilityPrincipalRow | undefined {
    return this.db.prepare('SELECT * FROM legacy_compatibility_principals WHERE id = ?').get(id) as
      | LegacyCompatibilityPrincipalRow
      | undefined
  }

  listLegacyCompatibilityPrincipals(runId: string): LegacyCompatibilityPrincipalRow[] {
    return this.db
      .prepare(
        `SELECT * FROM legacy_compatibility_principals
       WHERE run_id = ? ORDER BY rowid`
      )
      .all(runId) as LegacyCompatibilityPrincipalRow[]
  }

  getLegacyCoordinatorPrincipal(runId: string): LegacyCompatibilityPrincipalRow | undefined {
    return getLegacyCoordinatorPrincipal(this.db, runId)
  }
}
