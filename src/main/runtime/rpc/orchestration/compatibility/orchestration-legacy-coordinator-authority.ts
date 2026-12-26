import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationCompatibilityCallerAuthority } from '../../../orchestration/terminal-authority/orchestration-compatibility-authority'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import type { LegacyCompatibilityPrincipalRow } from '../../../orchestration/db/orchestration-records'
import type { RpcRequest } from '../../core'
import type { LegacyCoordinatorAuthorityProof } from '../../../orchestration/db/legacy/legacy-compatibility-principals'
import {
  resolveAttestedLegacyPrincipal,
  verifyAttestedLegacyCandidate,
  type LegacyPrincipalCandidate
} from './orchestration-legacy-authority'
import {
  equivalentLegacyPaneKey,
  legacyCoordinatorReadOnly
} from './orchestration-legacy-process-identity'

export class LegacyCoordinatorAuthority {
  constructor(private readonly runtime: OrcaRuntimeService) {}

  resolve(
    request: RpcRequest,
    requestedRunId?: string,
    guardedRunUse = false
  ): LegacyCoordinatorAuthorityProof | undefined {
    const db = this.runtime.getOrchestrationDb()
    const adoption = db.legacyPrincipals.getLegacyAdoption()
    if (!adoption) {
      return undefined
    }
    // Omitted Run means caller binding first; only unbound callers may fall back to the adopted Run.
    const requestedRun = requestedRunId ?? boundRunId(db, request) ?? adoption.adopted_run_id
    if (requestedRun !== adoption.adopted_run_id) {
      return undefined
    }
    const candidate = db.legacyCandidates.resolveLegacyCoordinatorCandidate({
      runId: adoption.adopted_run_id,
      terminalHandle: request.orchestrationCompatibilityEvidence?.terminalHandle,
      paneKey: request.orchestrationCompatibilityEvidence?.paneKey
    })
    if (!candidate) {
      const evidence = request.orchestrationCompatibilityEvidence
      if (!evidence) {
        return undefined
      }
      const run = db.runs.getRun(adoption.adopted_run_id)
      const principal = db.legacyPrincipals.getLegacyCoordinatorPrincipal(adoption.adopted_run_id)
      // An unclaimed adopted Run has no coordinator to fence, including a revoked principal.
      if (!run?.coordinator_pane_key && principal?.status !== 'committed') {
        return undefined
      }
      const caller = this.runtime.verifyOrchestrationCompatibilityCaller(evidence)
      // Trusted DB binding admits its owner even where attestation is unavailable.
      if (run && (ownsRunBinding(run, caller) || ownsRunBinding(run, evidence))) {
        return undefined
      }
      // Fence only known legacy coordinators; other callers need the honest downstream error, not unusable takeover guidance.
      if (
        !evidence.terminalHandle ||
        !db.legacyCandidates.isLegacyCoordinatorHandle(
          adoption.adopted_run_id,
          evidence.terminalHandle
        )
      ) {
        return undefined
      }
      throw legacyCoordinatorReadOnly()
    }
    const existing = db.legacyPrincipals.getLegacyCoordinatorPrincipal(adoption.adopted_run_id)
    const proofCandidate = existing
      ? this.candidate(adoption.adopted_run_id, existing)
      : this.candidate(adoption.adopted_run_id, candidate)
    const attestation = verifyAttestedLegacyCandidate({
      runtime: this.runtime,
      evidence: request.orchestrationCompatibilityEvidence,
      candidate: proofCandidate
    })
    const run = db.runs.getRun(adoption.adopted_run_id)
    if (!run || !this.bindingMatches(run, proofCandidate)) {
      throw legacyCoordinatorReadOnly()
    }
    if (existing && !this.principalMatchesAttestation(existing, attestation)) {
      throw legacyCoordinatorReadOnly()
    }
    const principal = existing
      ? existing
      : request.method === 'orchestration.runUse' && !guardedRunUse
        ? resolveAttestedLegacyPrincipal({
            runtime: this.runtime,
            evidence: request.orchestrationCompatibilityEvidence,
            candidate: proofCandidate,
            authority: attestation
          })
        : undefined
    return {
      runId: run.id,
      principalId: principal?.id ?? null,
      pendingAttestation: guardedRunUse && !existing ? attestation : undefined,
      terminalHandle: proofCandidate.terminalHandle,
      paneKey: proofCandidate.paneKey,
      consumerGeneration: run.consumer_generation
    }
  }

  revalidate(request: RpcRequest, proof: LegacyCoordinatorAuthorityProof): string {
    const db = this.runtime.getOrchestrationDb()
    const adoption = db.legacyPrincipals.getLegacyAdoption()
    const run = db.runs.getRun(proof.runId)
    if (
      adoption?.adopted_run_id !== proof.runId ||
      !run ||
      run.consumer_generation !== proof.consumerGeneration
    ) {
      throw legacyCoordinatorReadOnly()
    }
    const candidate = this.candidate(proof.runId, proof)
    const principal = db.legacyPrincipals.getLegacyCoordinatorPrincipal(proof.runId)
    if (proof.principalId) {
      if (
        principal?.id !== proof.principalId ||
        principal.status !== 'committed' ||
        principal.terminal_handle !== proof.terminalHandle ||
        !equivalentLegacyPaneKey(principal.pane_key, proof.paneKey)
      ) {
        throw legacyCoordinatorReadOnly()
      }
    } else if (
      principal &&
      (principal.status !== 'committed' ||
        principal.terminal_handle !== proof.terminalHandle ||
        !equivalentLegacyPaneKey(principal.pane_key, proof.paneKey))
    ) {
      throw legacyCoordinatorReadOnly()
    }
    const attestation = verifyAttestedLegacyCandidate({
      runtime: this.runtime,
      evidence: request.orchestrationCompatibilityEvidence,
      candidate
    })
    if (principal && !this.principalMatchesAttestation(principal, attestation)) {
      throw legacyCoordinatorReadOnly()
    }
    const pending = proof.pendingAttestation
    if (
      pending &&
      (pending.processIncarnation !== attestation.processIncarnation ||
        pending.launchTokenHash !== attestation.launchTokenHash ||
        JSON.stringify(pending.hostScope) !== JSON.stringify(attestation.hostScope))
    ) {
      throw legacyCoordinatorReadOnly()
    }
    if (!this.bindingMatches(run, candidate)) {
      throw legacyCoordinatorReadOnly()
    }
    return run.id
  }

  private candidate(
    runId: string,
    identity: {
      terminalHandle?: string
      terminal_handle?: string
      paneKey?: string
      pane_key?: string
    }
  ): LegacyPrincipalCandidate {
    return {
      runId,
      role: 'coordinator',
      terminalHandle: identity.terminalHandle ?? (identity.terminal_handle as string),
      paneKey: identity.paneKey ?? (identity.pane_key as string)
    }
  }

  private bindingMatches(
    run: { coordinator_handle: string | null; coordinator_pane_key: string | null },
    candidate: LegacyPrincipalCandidate
  ): boolean {
    return (
      !run.coordinator_pane_key ||
      (run.coordinator_handle === candidate.terminalHandle &&
        equivalentLegacyPaneKey(run.coordinator_pane_key, candidate.paneKey))
    )
  }

  private principalMatchesAttestation(
    principal: LegacyCompatibilityPrincipalRow,
    attestation: OrchestrationCompatibilityCallerAuthority
  ): boolean {
    return (
      principal.status === 'committed' &&
      principal.host_scope === JSON.stringify(attestation.hostScope) &&
      principal.terminal_handle === attestation.terminalHandle &&
      equivalentLegacyPaneKey(principal.pane_key, attestation.paneKey) &&
      principal.launch_token_hash === attestation.launchTokenHash &&
      principal.process_incarnation === attestation.processIncarnation
    )
  }
}

function ownsRunBinding(
  run: { coordinator_handle: string | null; coordinator_pane_key: string | null },
  identity: { terminalHandle?: string; paneKey?: string } | null
): boolean {
  return Boolean(
    identity?.terminalHandle &&
    run.coordinator_pane_key &&
    run.coordinator_handle === identity.terminalHandle &&
    equivalentLegacyPaneKey(run.coordinator_pane_key, identity.paneKey)
  )
}

function boundRunId(db: OrchestrationDb, request: RpcRequest): string | undefined {
  const paneKey = request.orchestrationCompatibilityEvidence?.paneKey
  return paneKey ? db.runs.getCurrentRunForPane(paneKey)?.id : undefined
}
