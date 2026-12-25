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

type TurnStartKind = AgentPromptTurnStartEvidence['kind']

type TurnStartClaim = {
  generation: number
  kind: TurnStartKind
  /** Hook turn-start timestamp, or the lifecycle working sequence the turn was attributed to. */
  value: number
  requestId: string
}

export class AgentPromptRequestCorrelation {
  private readonly requestsByPty = new Map<string, AgentPromptRequestBaseline[]>()
  private readonly claimsByPty = new Map<string, TurnStartClaim[]>()
  /** A turn shows as both a hook start and a title edge: the edge still due once the other settled
   *  `requestId`, the first one past `after`, which no later request may claim. */
  private readonly dueEdgeByPty = new Map<
    string,
    { generation: number; kind: TurnStartKind; after: number; requestId: string }
  >()

  register(ptyId: string, request: AgentPromptRequestBaseline): void {
    const requests = this.requestsByPty.get(ptyId) ?? []
    const existing = requests.findIndex(
      (candidate) =>
        candidate.generation === request.generation && candidate.requestId === request.requestId
    )
    if (existing !== -1) {
      requests.splice(existing, 1)
    }
    const due = this.dueEdgeByPty.get(ptyId)
    const baseline = {
      workingSequence: request.baselineWorkingSequence,
      workingStartedAt: request.baselineExplicitWorkingStartedAt
    }
    if (due && edgeValue(baseline, due.kind) > due.after) {
      this.dueEdgeByPty.delete(ptyId)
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
    this.dueEdgeByPty.delete(ptyId)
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
    this.claimDueEdge(ptyId, generation, evidence)
    let claim: TurnStartClaim | null
    if (evidence.kind === 'lifecycle') {
      this.allocateLifecycleClaims(ptyId, generation, evidence)
      claim = this.findClaim(ptyId, generation, requestId)
    } else {
      const first = requests.find(
        (candidate) =>
          candidate.generation === generation && isTurnStartAfterBaseline(evidence, candidate)
      )
      if (first && first.requestId !== requestId) {
        return false
      }
      claim = this.nextFreeClaim(ptyId, generation, baselineWorkingSequence, evidence, requestId)
    }
    if (!claim) {
      return false
    }
    const owner = this.claimOwner(ptyId, claim)
    if (owner && owner !== requestId) {
      return false
    }
    this.recordClaim(ptyId, claim)
    this.forget(ptyId, generation, requestId)
    const kind = evidence.kind === 'hook' ? 'lifecycle' : 'hook'
    // The title edge is read first, so only a title-settled turn can already show its other edge.
    const after =
      kind === 'lifecycle' ? evidence.workingSequence : (baselineExplicitWorkingStartedAt ?? 0)
    this.dueEdgeByPty.set(ptyId, { generation, kind, after, requestId })
    this.claimDueEdge(ptyId, generation, evidence)
    return true
  }

  private claimDueEdge(
    ptyId: string,
    generation: number,
    evidence: AgentPromptTurnStartEvidence
  ): void {
    const due = this.dueEdgeByPty.get(ptyId)
    const value = due ? edgeValue(evidence, due.kind) : 0
    if (!due || due.generation !== generation || value <= due.after) {
      return
    }
    this.dueEdgeByPty.delete(ptyId)
    const { kind, requestId } = due
    const claim = {
      generation,
      kind,
      value: kind === 'lifecycle' ? due.after + 1 : value,
      requestId
    }
    if (!this.claimOwner(ptyId, claim)) {
      this.recordClaim(ptyId, claim)
    }
  }

  private allocateLifecycleClaims(
    ptyId: string,
    generation: number,
    evidence: Extract<AgentPromptTurnStartEvidence, { kind: 'lifecycle' }>
  ): void {
    for (const candidate of this.requestsByPty.get(ptyId) ?? []) {
      if (
        candidate.generation !== generation ||
        !isTurnStartAfterBaseline(evidence, candidate) ||
        this.findClaim(ptyId, generation, candidate.requestId)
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

  private findClaim(ptyId: string, generation: number, requestId: string): TurnStartClaim | null {
    return (
      this.claimsByPty
        .get(ptyId)
        ?.find((claim) => claim.generation === generation && claim.requestId === requestId) ?? null
    )
  }

  private claimOwner(ptyId: string, claim: TurnStartClaim): string | null {
    return (
      this.claimsByPty
        .get(ptyId)
        ?.find(
          (existing) =>
            existing.generation === claim.generation &&
            existing.kind === claim.kind &&
            existing.value === claim.value
        )?.requestId ?? null
    )
  }

  private recordClaim(ptyId: string, claim: TurnStartClaim): void {
    const claims = this.claimsByPty.get(ptyId) ?? []
    const existing = claims.findIndex(
      (candidate) =>
        candidate.generation === claim.generation &&
        candidate.kind === claim.kind &&
        candidate.value === claim.value
    )
    if (existing === -1) {
      claims.push(claim)
      if (claims.length > REQUESTS_PER_PTY_LIMIT) {
        claims.splice(0, claims.length - REQUESTS_PER_PTY_LIMIT)
      }
    } else {
      claims[existing] = claim
    }
    this.claimsByPty.set(ptyId, claims)
  }

  private nextFreeClaim(
    ptyId: string,
    generation: number,
    baselineWorkingSequence: number,
    evidence: AgentPromptTurnStartEvidence,
    requestId: string
  ): TurnStartClaim | null {
    if (evidence.kind === 'hook') {
      return { generation, kind: 'hook', value: evidence.workingStartedAt, requestId }
    }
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

function edgeValue(
  turn: { workingSequence: number; workingStartedAt: number | null },
  kind: TurnStartKind
): number {
  return kind === 'lifecycle' ? turn.workingSequence : (turn.workingStartedAt ?? 0)
}

function isTurnStartAfterBaseline(
  evidence: AgentPromptTurnStartEvidence,
  baseline: { baselineWorkingSequence: number; baselineExplicitWorkingStartedAt: number | null }
): boolean {
  return evidence.kind === 'lifecycle'
    ? evidence.workingSequence > baseline.baselineWorkingSequence
    : evidence.workingStartedAt > (baseline.baselineExplicitWorkingStartedAt ?? 0)
}
