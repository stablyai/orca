import type { AgentPromptTurnStartEvidence } from './agent-prompt-submission-verification'

/** Attribute each PTY-wide turn to the oldest eligible queued prompt; one turn cannot settle multiple requests. */

// Stalled entries persist until PTY/generation removal; bound the backlog.
const REQUESTS_PER_PTY_LIMIT = 1_024

export type AgentPromptRequestBaseline = {
  generation: number
  requestId: string
  baselineWorkingSequence: number
  baselineExplicitWorkingStartedAt: number | null
  /** The agent reported idle at Enter, so no earlier request can still be queued. */
  baselineIdle: boolean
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
    let claim: TurnStartClaim | null
    if (evidence.kind === 'lifecycle') {
      this.allocateLifecycleClaims(ptyId, generation, evidence)
      claim = this.findClaim(ptyId, generation, requestId)
    } else {
      claim = this.allocateHookClaims(ptyId, generation, evidence, requestId)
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
    return true
  }

  /** Like allocateLifecycleClaims: a stalled request whose observer is gone must not block the pane. */
  private allocateHookClaims(
    ptyId: string,
    generation: number,
    evidence: Extract<AgentPromptTurnStartEvidence, { kind: 'hook' }>,
    requestId: string
  ): TurnStartClaim | null {
    const requests = this.requestsByPty.get(ptyId) ?? []
    // An Enter that met a reported idle proves no earlier request is still queued.
    const idle = Math.max(
      requests.findLastIndex(
        (candidate) => candidate.generation === generation && candidate.baselineIdle
      ),
      0
    )
    for (const stalled of requests.slice(0, idle)) {
      this.forget(ptyId, generation, stalled.requestId)
    }
    const unsettled = requests.filter(
      (candidate) =>
        candidate.generation === generation &&
        !this.findClaim(ptyId, generation, candidate.requestId)
    )
    // A baseline turn began after every earlier Enter, so the oldest unsettled request owns it.
    for (const [index, candidate] of unsettled.entries()) {
      const startedAt = candidate.baselineExplicitWorkingStartedAt
      if (startedAt !== null) {
        this.claimOldestUnsettled(
          ptyId,
          generation,
          { kind: 'hook', workingStartedAt: startedAt },
          unsettled.slice(0, index)
        )
      }
    }
    this.claimOldestUnsettled(ptyId, generation, evidence, unsettled)
    return this.findClaim(ptyId, generation, requestId)
  }

  private claimOldestUnsettled(
    ptyId: string,
    generation: number,
    evidence: Extract<AgentPromptTurnStartEvidence, { kind: 'hook' }>,
    candidates: AgentPromptRequestBaseline[]
  ): void {
    if (this.claimOwner(ptyId, { generation, kind: 'hook', value: evidence.workingStartedAt })) {
      return
    }
    const owner = candidates.find(
      (candidate) =>
        isTurnStartAfterBaseline(evidence, candidate) &&
        !this.findClaim(ptyId, generation, candidate.requestId)
    )
    if (owner) {
      this.recordClaim(ptyId, {
        generation,
        kind: 'hook',
        value: evidence.workingStartedAt,
        requestId: owner.requestId
      })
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

  private claimOwner(
    ptyId: string,
    claim: Pick<TurnStartClaim, 'generation' | 'kind' | 'value'>
  ): string | null {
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
