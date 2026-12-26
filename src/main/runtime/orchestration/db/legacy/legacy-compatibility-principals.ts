import { OrchestrationStore } from '../orchestration-store'
import type {
  LegacyAdoptionRow,
  LegacyCompatibilityPrincipalRow,
  LegacyPrincipalRole
} from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationCompatibilityCallerAuthority } from '../../terminal-authority/orchestration-compatibility-authority'
import { ORCHESTRATION_LEGACY_RUN_ID as LEGACY_RUN_ID } from '../../../../../shared/orchestration/orchestration-rpc-contract'
import { LEGACY_CONTRACT_VERSION } from '../contract-constants'
import { generateId } from '../generated-id'
import { LEGACY_ADOPTION_COLUMN_LIST } from '../row-column-lists'

export type LegacyCoordinatorAuthorityProof = Readonly<{
  runId: string
  principalId: string | null
  pendingAttestation?: OrchestrationCompatibilityCallerAuthority
  terminalHandle: string
  paneKey: string
  consumerGeneration: number
}>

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

export class LegacyPrincipalStore extends OrchestrationStore {
  getLegacyAdoption(): LegacyAdoptionRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list names every column of the row type, and a missing one fails compilation.
    return this.db
      .prepare(
        `SELECT ${LEGACY_ADOPTION_COLUMN_LIST} FROM legacy_adoptions WHERE source_run_id = ?`
      )
      .get(LEGACY_RUN_ID) as LegacyAdoptionRow | undefined
  }

  resolveCoordinatorForBinding(
    proof: LegacyCoordinatorAuthorityProof
  ): LegacyCompatibilityPrincipalRow | undefined {
    if (proof.principalId) {
      return this.getLegacyCompatibilityPrincipal(proof.principalId)
    }
    const pending = proof.pendingAttestation
    if (!pending) {
      return undefined
    }
    return this.commitLegacyCompatibilityPrincipal({
      runId: proof.runId,
      role: 'coordinator',
      terminalHandle: proof.terminalHandle,
      paneKey: proof.paneKey,
      hostScope: JSON.stringify(pending.hostScope),
      launchTokenHash: pending.launchTokenHash,
      processIncarnation: pending.processIncarnation
    }).principal
  }

  commitLegacyCompatibilityPrincipal(params: LegacyPrincipalCommit): {
    principal: LegacyCompatibilityPrincipalRow
    duplicate: boolean
  } {
    const result = this.commitPrincipal(params)
    if (!result.duplicate && !this.db.isTransaction) {
      this.orchestration.crewChanges.notify(new Set(['topology']))
    }
    return result
  }

  private commitPrincipal(params: LegacyPrincipalCommit): {
    principal: LegacyCompatibilityPrincipalRow
    duplicate: boolean
  } {
    // A guarded run-use owns the transaction and publishes topology after binding.
    const ownsTransaction = !this.db.isTransaction
    if (ownsTransaction) {
      this.db.exec('BEGIN IMMEDIATE')
    }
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
        if (ownsTransaction) {
          this.db.exec('COMMIT')
        }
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
      if (ownsTransaction) {
        this.db.exec('COMMIT')
      }
      return { principal, duplicate: false }
    } catch (error) {
      if (ownsTransaction) {
        this.db.exec('ROLLBACK')
      }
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
    return this.db
      .prepare(
        `SELECT * FROM legacy_compatibility_principals
       WHERE run_id = ? AND role = 'coordinator'`
      )
      .get(runId) as LegacyCompatibilityPrincipalRow | undefined
  }
}
