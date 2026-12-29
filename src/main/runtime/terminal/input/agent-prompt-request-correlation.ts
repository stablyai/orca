import {
  AgentPromptDueEdges,
  type DueEdge,
  type TurnFacts,
  type TurnStartKind
} from './agent-prompt-due-edges'
import { firstFreeSequence, isTurnStartAfterBaseline } from './agent-prompt-turn-order'
import type {
  AgentPromptActivity,
  AgentPromptTurnStartEvidence
} from './agent-prompt-submission-verification'

/** Attribute each PTY-wide turn to the oldest eligible queued prompt; one turn cannot settle multiple requests. */

// Stalled entries persist until PTY/generation removal; bound the backlog.
const REQUESTS_PER_PTY_LIMIT = 1_024

export type AgentPromptRequestBaseline = {
  generation: number
  requestId: string
  baselineWorkingSequence: number
  baselineExplicitWorkingStartedAt: number | null
  /** Its send still polls for the turn, so an edge it is owed will be claimed. */
  watched?: true
}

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
  private readonly dueEdges = new AgentPromptDueEdges()

  dueEdge(ptyId: string): DueEdge | undefined {
    return this.dueEdges.get(ptyId)
  }

  /** Registers a request whose send now watches for its turn. */
  registerWatched(
    ptyId: string,
    requestId: string,
    baseline: AgentPromptActivity,
    dueEdgeBeforeWrite: DueEdge | undefined
  ): void {
    const { generation } = baseline
    // A prompt written wholly after the last turn was credited has no earlier watch to confuse it with.
    if (
      dueEdgeBeforeWrite === this.dueEdges.get(ptyId) &&
      !this.watchedRequests(ptyId, generation).length
    ) {
      this.dueEdges.forget(ptyId)
    }
    this.settleDueEdge(ptyId, baseline)
    this.register(ptyId, {
      generation,
      requestId,
      baselineWorkingSequence: baseline.workingSequence,
      baselineExplicitWorkingStartedAt: baseline.explicitWorkingStartedAt,
      watched: true
    })
  }

  endWatch(ptyId: string, generation: number, requestId: string): void {
    const request = this.watchedRequests(ptyId, generation).find(
      (candidate) => candidate.requestId === requestId
    )
    delete request?.watched
  }

  /** Whether every turn edge since `baseline` belongs to a prompt written before the asking one. */
  isEarlierPromptTurn(
    ptyId: string,
    baseline: AgentPromptActivity,
    current: AgentPromptActivity
  ): boolean {
    const { generation, workingSequence, explicitWorkingStartedAt: hookStart } = current
    const newHook = (hookStart ?? 0) > (baseline.explicitWorkingStartedAt ?? 0)
    if (!newHook && workingSequence <= baseline.workingSequence) {
      return false
    }
    this.settleDueEdge(ptyId, current)
    const watched = this.watchedRequests(ptyId, generation)
    if (
      newHook &&
      !this.claimOwner(ptyId, { generation, kind: 'hook', value: hookStart ?? 0 }) &&
      !watched.some((request) => (hookStart ?? 0) > (request.baselineExplicitWorkingStartedAt ?? 0))
    ) {
      return false
    }
    const taken = this.claimedValues(ptyId, generation, 'lifecycle')
    for (const request of watched) {
      // A hook claim leaves this request's title edge still to come.
      if (!this.ownsClaim(ptyId, generation, 'lifecycle', request.requestId)) {
        taken.add(firstFreeSequence(taken, request.baselineWorkingSequence))
      }
    }
    return firstFreeSequence(taken, baseline.workingSequence) > workingSequence
  }

  /** Credits the edge still due to its turn, or drops it once that turn is over. */
  settleDueEdge(ptyId: string, activity: AgentPromptActivity): void {
    this.claimDueEdge(ptyId, activity.generation, {
      workingSequence: activity.workingSequence,
      workingStartedAt: activity.explicitWorkingStartedAt,
      restedAt: activity.explicitRestedAt
    })
  }

  private watchedRequests(ptyId: string, generation: number): AgentPromptRequestBaseline[] {
    return (this.requestsByPty.get(ptyId) ?? []).filter(
      (request) => request.watched && request.generation === generation
    )
  }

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
    this.dueEdges.forget(ptyId)
  }

  hasRequests(ptyId: string): boolean {
    return (this.requestsByPty.get(ptyId)?.length ?? 0) > 0
  }

  /** A hook report as it arrives: an edge still due to a settled prompt is credited first. */
  settleHookReport(ptyId: string, activity: AgentPromptActivity): void {
    this.settleDueEdge(ptyId, activity)
    if (activity.explicitWorkingStartedAt) {
      this.settleHookTurnStart(ptyId, activity.generation, activity.explicitWorkingStartedAt)
    }
  }

  /** Gives a hook turn start to the oldest request without one, even after its observer stopped waiting. */
  settleHookTurnStart(ptyId: string, generation: number, workingStartedAt: number): void {
    if (this.claimOwner(ptyId, { generation, kind: 'hook', value: workingStartedAt })) {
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
    this.claimDueEdge(ptyId, generation, evidence)
    if (evidence.kind === 'lifecycle') {
      this.allocateLifecycleClaims(ptyId, generation, evidence)
    } else {
      this.settleHookTurnStart(ptyId, generation, evidence.workingStartedAt)
    }
    if (!this.ownsClaim(ptyId, generation, evidence.kind, requestId)) {
      return false
    }
    this.forget(ptyId, generation, requestId)
    const otherKind: TurnStartKind = evidence.kind === 'lifecycle' ? 'hook' : 'lifecycle'
    if (this.ownsClaim(ptyId, generation, otherKind, requestId)) {
      return true
    }
    // A lost turn end leaves an earlier turn's credited start showing.
    const lastHookStart = Math.max(
      baselineExplicitWorkingStartedAt ?? 0,
      ...this.claimedValues(ptyId, generation, 'hook')
    )
    this.dueEdges.expect(ptyId, { generation, requestId, lastHookStart }, evidence)
    this.claimDueEdge(ptyId, generation, evidence)
    return true
  }

  private claimDueEdge(ptyId: string, generation: number, current: TurnFacts): void {
    const edge = this.dueEdges.take(ptyId, generation, current)
    if (edge && !this.claimOwner(ptyId, edge)) {
      const { kind, value, requestId } = edge
      this.recordClaim(ptyId, { generation, kind, value, requestId })
    }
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

  private claimOwner(ptyId: string, claim: Omit<TurnStartClaim, 'requestId'>): string | null {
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
    const sequence = firstFreeSequence(
      this.claimedValues(ptyId, generation, 'lifecycle'),
      baselineWorkingSequence
    )
    return sequence <= evidence.workingSequence
      ? { generation, kind: 'lifecycle', value: sequence, requestId }
      : null
  }

  private claimedValues(ptyId: string, generation: number, kind: TurnStartKind): Set<number> {
    return new Set(
      (this.claimsByPty.get(ptyId) ?? [])
        .filter((claim) => claim.generation === generation && claim.kind === kind)
        .map((claim) => claim.value)
    )
  }
}
