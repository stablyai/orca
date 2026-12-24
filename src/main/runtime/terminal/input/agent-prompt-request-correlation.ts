import type { AgentPromptTurnStartEvidence } from './agent-prompt-submission-verification'

/** A turn belongs to its named brief or the oldest eligible prompt. It can settle only one request. */

// Stalled entries persist until PTY/generation removal; bound the backlog.
const REQUESTS_PER_PTY_LIMIT = 1_024

export type AgentPromptRequestBaseline = {
  generation: number
  requestId: string
  baselineWorkingSequence: number
  baselineExplicitWorkingStartedAt: number | null
  codexBrief?: { dispatchId: string; enteredAt: number }
}

type TurnStartClaim = {
  generation: number
  kind: 'hook' | 'lifecycle'
  /** Hook turn-start timestamp, or the lifecycle working sequence the turn was attributed to. */
  value: number
  requestId: string
  bypass?: { dispatchId: string; sequence: number }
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
    const hook = evidence.kind === 'hook' ? evidence : evidence.hook
    const brief = hook?.codexBrief
    // Only a fresh turn naming the Windows brief can jump the queue.
    const named =
      hook &&
      brief &&
      requests.find(
        (candidate) =>
          candidate.generation === generation &&
          candidate.codexBrief?.dispatchId === brief.dispatchId &&
          candidate.codexBrief.enteredAt < brief.startedAt &&
          candidate.codexBrief.enteredAt < hook.workingStartedAt &&
          isTurnStartAfterBaseline(hook, candidate) &&
          isTurnStartAfterBaseline(evidence, candidate)
      )
    const first =
      hook &&
      requests.find(
        (candidate) =>
          candidate.generation === generation && isTurnStartAfterBaseline(hook, candidate)
      )
    const bypass = named && named !== first ? named : undefined
    // A title that started during the paste predates this brief. Its hook is a separate start.
    const separate =
      named === request &&
      brief?.lifecycleStartedAt !== undefined &&
      request.codexBrief !== undefined &&
      brief.lifecycleStartedAt < request.codexBrief.enteredAt &&
      !this.findClaim(ptyId, generation, requestId)
    let claim: TurnStartClaim | null
    if (evidence.kind === 'lifecycle' && !separate) {
      // Codex can set the title after Enter but before its hook starts.
      if (
        brief?.lifecycleStartedAt !== undefined &&
        brief.lifecycleStartedAt >= (bypass?.codexBrief?.enteredAt ?? brief.startedAt)
      ) {
        this.reserveNamedLifecycle(ptyId, generation, evidence, bypass)
      }
      this.allocateLifecycleClaims(ptyId, generation, evidence)
      claim = this.findClaim(ptyId, generation, requestId)
    } else {
      if (!hook || (named ?? first) !== request) {
        return false
      }
      const sequence =
        evidence.kind === 'lifecycle' ? evidence.workingSequence : baselineWorkingSequence
      claim = {
        generation,
        kind: 'hook',
        value: hook.workingStartedAt,
        requestId,
        // An in-order hook leaves later starts for the next send.
        ...(bypass && brief
          ? { bypass: { dispatchId: brief.dispatchId, sequence: sequence + 1 } }
          : {})
      }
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

  // Save the match while the hook is still live. The next poll may see only an idle title.
  observeWorkingTitle(
    ptyId: string,
    sequence: number,
    matches: (generation: number, dispatchId: string, startedAt: number) => boolean
  ): void {
    if (!this.requestsByPty.get(ptyId)?.length) {
      return
    }
    const prior = this.claimsByPty
      .get(ptyId)
      ?.findLast((claim) => claim.bypass?.sequence === sequence)
    if (prior?.bypass && matches(prior.generation, prior.bypass.dispatchId, prior.value)) {
      this.recordClaim(ptyId, {
        generation: prior.generation,
        kind: 'lifecycle',
        requestId: prior.requestId,
        value: sequence
      })
    }
  }

  // The title and the named hook can report the same start on different polls.
  private reserveNamedLifecycle(
    ptyId: string,
    generation: number,
    evidence: Extract<AgentPromptTurnStartEvidence, { kind: 'lifecycle' }>,
    named?: AgentPromptRequestBaseline
  ): void {
    const { hook, workingSequence } = evidence
    if (!hook?.codexBrief) {
      return
    }
    const claims = this.claimsByPty.get(ptyId) ?? []
    const prior = claims.find(
      (claim) =>
        claim.generation === generation &&
        claim.kind === 'hook' &&
        claim.value === hook.workingStartedAt
    )
    if (
      prior &&
      (prior.bypass?.dispatchId !== hook.codexBrief.dispatchId ||
        prior.bypass.sequence > workingSequence)
    ) {
      return
    }
    const sequence = prior?.bypass?.sequence ?? workingSequence
    const requestId = prior?.requestId ?? named?.requestId
    const taken = claims.some(
      (claim) =>
        claim.generation === generation &&
        claim.kind === 'lifecycle' &&
        (claim.value === sequence || claim.requestId === requestId)
    )
    if (requestId && !taken) {
      this.recordClaim(ptyId, { generation, kind: 'lifecycle', value: sequence, requestId })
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
