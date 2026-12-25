import type { AgentPromptTurnStartEvidence } from './agent-prompt-submission-verification'

/** Attribute each PTY-wide turn to the oldest eligible queued prompt; one turn cannot settle multiple requests. */

// Stalled entries persist until PTY/generation removal; bound the backlog.
const REQUESTS_PER_PTY_LIMIT = 1_024

export type AgentPromptRequestBaseline = {
  generation: number
  requestId: string
  baselineWorkingSequence: number
  baselineExplicitWorkingStartedAt: number | null
}

type TurnStartClaim = {
  generation: number
  kind: 'hook' | 'lifecycle'
  /** Hook turn-start timestamp, or the lifecycle working sequence the turn was attributed to. */
  value: number
  requestId: string
}

export class AgentPromptRequestCorrelation {
  private readonly requestsByPty = new Map<string, AgentPromptRequestBaseline[]>()
  private readonly claimsByPty = new Map<string, TurnStartClaim[]>()

  register(ptyId: string, request: AgentPromptRequestBaseline): void {
    const requests = this.requestsByPty.get(ptyId) ?? []
    const existing = requests.findIndex(
      (candidate) =>
        candidate.generation === request.generation && candidate.requestId === request.requestId
    )
    if (existing !== -1) {
      requests.splice(existing, 1)
    }
    requests.push(request)
    if (requests.length > REQUESTS_PER_PTY_LIMIT) {
      requests.splice(0, requests.length - REQUESTS_PER_PTY_LIMIT)
    }
    this.requestsByPty.set(ptyId, requests)
  }

  forget(ptyId: string, generation: number, requestId: string): void {
    const requests = this.requestsByPty.get(ptyId)
    const index = requests?.findIndex(
      (candidate) => candidate.generation === generation && candidate.requestId === requestId
    )
    if (requests && index !== undefined && index !== -1) {
      requests.splice(index, 1)
    }
  }

  clearForPty(ptyId: string): void {
    this.requestsByPty.delete(ptyId)
    this.claimsByPty.delete(ptyId)
  }

  hasRequests(ptyId: string): boolean {
    return (this.requestsByPty.get(ptyId)?.length ?? 0) > 0
  }

  /** Gives a hook turn start to the oldest request without one, even after its observer stopped waiting. */
  settleHookTurnStart(ptyId: string, generation: number, workingStartedAt: number): void {
    const alreadyClaimed = this.claimsByPty
      .get(ptyId)
      ?.some(
        (claim) =>
          claim.generation === generation &&
          claim.kind === 'hook' &&
          claim.value === workingStartedAt
      )
    if (alreadyClaimed) {
      return
    }
    const oldest = this.requestsByPty
      .get(ptyId)
      ?.find(
        (candidate) =>
          candidate.generation === generation &&
          isTurnStartAfterBaseline({ kind: 'hook', workingStartedAt }, candidate) &&
          !this.ownsClaim(ptyId, generation, 'hook', candidate.requestId)
      )
    if (oldest) {
      this.recordClaim(ptyId, {
        generation,
        kind: 'hook',
        value: workingStartedAt,
        requestId: oldest.requestId
      })
    }
  }

  acceptTurnStart(
    ptyId: string,
    generation: number,
    requestId: string,
    baselineWorkingSequence: number,
    baselineExplicitWorkingStartedAt: number | null,
    evidence: AgentPromptTurnStartEvidence
  ): boolean {
    if (
      !isTurnStartAfterBaseline(evidence, {
        baselineWorkingSequence,
        baselineExplicitWorkingStartedAt
      })
    ) {
      return false
    }
    const requests = this.requestsByPty.get(ptyId) ?? []
    const request = requests.find(
      (candidate) => candidate.generation === generation && candidate.requestId === requestId
    )
    // Restart-restored receipts lack registrations; keep queued rather than claim an unrelated turn.
    if (
      !request ||
      request.baselineWorkingSequence !== baselineWorkingSequence ||
      request.baselineExplicitWorkingStartedAt !== baselineExplicitWorkingStartedAt
    ) {
      return false
    }
    if (evidence.kind === 'lifecycle') {
      this.allocateLifecycleClaims(ptyId, generation, evidence)
    } else {
      this.settleHookTurnStart(ptyId, generation, evidence.workingStartedAt)
    }
    if (!this.ownsClaim(ptyId, generation, evidence.kind, requestId)) {
      return false
    }
    this.forget(ptyId, generation, requestId)
    return true
  }

  private allocateLifecycleClaims(
    ptyId: string,
    generation: number,
    evidence: Extract<AgentPromptTurnStartEvidence, { kind: 'lifecycle' }>
  ): void {
    for (const candidate of (this.requestsByPty.get(ptyId) ?? []).slice()) {
      if (
        candidate.generation !== generation ||
        !isTurnStartAfterBaseline(evidence, candidate) ||
        this.ownsClaim(ptyId, generation, 'lifecycle', candidate.requestId)
      ) {
        continue
      }
      // A later baseline may have no free sequence while an earlier one still can claim; keep scanning.
      const claim = this.nextFreeClaim(
        ptyId,
        generation,
        candidate.baselineWorkingSequence,
        evidence,
        candidate.requestId
      )
      if (claim) {
        this.recordClaim(ptyId, claim)
      }
    }
  }

  /** Kinds stay separate: a hook claim must not hide a request from the lifecycle turn that is also its own. */
  private ownsClaim(
    ptyId: string,
    generation: number,
    kind: TurnStartClaim['kind'],
    requestId: string
  ): boolean {
    return (this.claimsByPty.get(ptyId) ?? []).some(
      (claim) =>
        claim.generation === generation && claim.kind === kind && claim.requestId === requestId
    )
  }

  private recordClaim(ptyId: string, claim: TurnStartClaim): void {
    const claims = this.claimsByPty.get(ptyId) ?? []
    claims.push(claim)
    this.claimsByPty.set(ptyId, claims)
    if (claims.length > REQUESTS_PER_PTY_LIMIT) {
      // Without its claim, a queued request would look unsettled and take a later turn.
      for (const dropped of claims.splice(0, claims.length - REQUESTS_PER_PTY_LIMIT)) {
        this.forget(ptyId, dropped.generation, dropped.requestId)
      }
    }
  }

  private nextFreeClaim(
    ptyId: string,
    generation: number,
    baselineWorkingSequence: number,
    evidence: Extract<AgentPromptTurnStartEvidence, { kind: 'lifecycle' }>,
    requestId: string
  ): TurnStartClaim | null {
    const claimed = new Set(
      (this.claimsByPty.get(ptyId) ?? [])
        .filter((claim) => claim.generation === generation && claim.kind === 'lifecycle')
        .map((claim) => claim.value)
    )
    let sequence = baselineWorkingSequence + 1
    while (claimed.has(sequence)) {
      sequence += 1
    }
    return sequence <= evidence.workingSequence
      ? { generation, kind: 'lifecycle', value: sequence, requestId }
      : null
  }
}

function isTurnStartAfterBaseline(
  evidence: AgentPromptTurnStartEvidence,
  baseline: { baselineWorkingSequence: number; baselineExplicitWorkingStartedAt: number | null }
): boolean {
  return evidence.kind === 'lifecycle'
    ? evidence.workingSequence > baseline.baselineWorkingSequence
    : evidence.workingStartedAt > (baseline.baselineExplicitWorkingStartedAt ?? 0)
}
