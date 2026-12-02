import type { AgentPromptTurnStartEvidence } from './agent-prompt-submission-verification'

/** Attribute each PTY-wide turn to the oldest eligible queued prompt; one turn cannot settle multiple requests. */

// Stalled entries persist until PTY/generation removal; bound the requests and the turns nobody waits for.
const REQUESTS_PER_PTY_LIMIT = 1_024

export type AgentPromptRequestBaseline = {
  generation: number
  requestId: string
  baselineWorkingSequence: number
  baselineExplicitWorkingStartedAt: number | null
}

/** The hook start, or the working sequence, of a turn that belongs to one request. */
type SettledTurnClaim =
  | { generation: number; kind: 'lifecycle'; value: number; requestId: string }
  | { generation: number; kind: 'hook'; value: number; requestId: string }

/** A hook start is null until the rows report the start of a turn its working sequence already settled. */
type HookTurnClaim = { generation: number; kind: 'hook'; value: number | null; requestId: string }

type TurnStartClaim = SettledTurnClaim | HookTurnClaim

/** The last turn a hook start settled; while its row is what the pane shows, a working edge is that turn's. */
type HookSettledTurn = {
  generation: number
  requestId: string
  workingStartedAt: number
  baselineWorkingSequence: number
}

export class AgentPromptRequestCorrelation {
  private readonly requestsByPty = new Map<string, AgentPromptRequestBaseline[]>()
  private readonly claimsByPty = new Map<string, TurnStartClaim[]>()
  private readonly hookSettledTurnByPty = new Map<string, HookSettledTurn>()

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
    this.hookSettledTurnByPty.delete(ptyId)
  }

  /** Whether the hook rows can still matter here: a request may settle, or a settled turn still owes its start. */
  expectsHookRow(ptyId: string): boolean {
    const claims = this.claimsByPty.get(ptyId) ?? []
    return (
      claims.some((claim) => claim.value === null) ||
      (this.requestsByPty.get(ptyId) ?? []).some(
        (candidate) => !this.findClaim(ptyId, candidate.generation, candidate.requestId)
      )
    )
  }

  /** Gives a hook turn start to the oldest unsettled request queued ahead of it, even once its observer is gone. */
  settleHookTurnStart(ptyId: string, workingStartedAt: number): void {
    const claims = this.claimsByPty.get(ptyId) ?? []
    // The rows repeat the running start on every change.
    if (claims.some((claim) => claim.kind === 'hook' && claim.value === workingStartedAt)) {
      return
    }
    // One turn reaches both channels: its start belongs to the request its working sequence already settled.
    const owed = claims.find(
      (claim): claim is HookTurnClaim => claim.kind === 'hook' && claim.value === null
    )
    if (owed) {
      owed.value = workingStartedAt
      return
    }
    const owner = (this.requestsByPty.get(ptyId) ?? []).find(
      (candidate) =>
        !this.findClaim(ptyId, candidate.generation, candidate.requestId) &&
        isTurnStartAfterBaseline({ kind: 'hook', workingStartedAt }, candidate)
    )
    // Stays registered until its own observer confirms it or the pane clears.
    if (owner) {
      this.recordClaim(ptyId, {
        generation: owner.generation,
        kind: 'hook',
        value: workingStartedAt,
        requestId: owner.requestId
      })
      this.hookSettledTurnByPty.set(ptyId, {
        generation: owner.generation,
        requestId: owner.requestId,
        workingStartedAt,
        baselineWorkingSequence: owner.baselineWorkingSequence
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
    let claim: SettledTurnClaim | null
    if (evidence.kind === 'lifecycle') {
      this.allocateLifecycleClaims(ptyId, generation, evidence)
    } else {
      this.settleHookTurnStart(ptyId, evidence.workingStartedAt)
    }
    claim = this.findClaim(ptyId, generation, requestId)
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

  private allocateLifecycleClaims(
    ptyId: string,
    generation: number,
    evidence: Extract<AgentPromptTurnStartEvidence, { kind: 'lifecycle' }>
  ): void {
    this.reserveEdgeForHookSettledTurn(ptyId, generation, evidence)
    for (const candidate of this.requestsByPty.get(ptyId) ?? []) {
      if (
        candidate.generation !== generation ||
        !isTurnStartAfterBaseline(evidence, candidate) ||
        this.findClaim(ptyId, generation, candidate.requestId)
      ) {
        continue
      }
      // A later baseline may have no free sequence while an earlier one still can claim; keep scanning.
      const sequence = this.nextFreeSequence(
        candidate.baselineWorkingSequence,
        this.claimedSequences(ptyId, generation)
      )
      if (sequence > evidence.workingSequence) {
        continue
      }
      this.recordClaim(ptyId, {
        generation,
        kind: 'lifecycle',
        value: sequence,
        requestId: candidate.requestId
      })
      const claims = this.claimsByPty.get(ptyId) ?? []
      // A newer turn on this channel has begun, so no earlier turn's hook start is still owed.
      for (let index = claims.length - 1; index >= 0; index--) {
        if (claims[index].value === null) {
          claims.splice(index, 1)
        }
      }
      claims.push({ generation, kind: 'hook', value: null, requestId: candidate.requestId })
    }
  }

  /** A working edge seen while a hook-settled turn's row is what the pane shows opens that turn, not a later request's. */
  private reserveEdgeForHookSettledTurn(
    ptyId: string,
    generation: number,
    evidence: Extract<AgentPromptTurnStartEvidence, { kind: 'lifecycle' }>
  ): void {
    const hookTurn = this.hookSettledTurnByPty.get(ptyId)
    const claims = this.claimsByPty.get(ptyId) ?? []
    if (
      !hookTurn ||
      hookTurn.generation !== generation ||
      hookTurn.workingStartedAt !== evidence.hookWorkingStartedAt ||
      hookTurn.baselineWorkingSequence >= evidence.workingSequence ||
      claims.some(
        (claim) =>
          claim.kind === 'lifecycle' &&
          claim.generation === generation &&
          (claim.requestId === hookTurn.requestId || claim.value === evidence.workingSequence)
      )
    ) {
      return
    }
    this.recordClaim(ptyId, {
      generation,
      kind: 'lifecycle',
      value: evidence.workingSequence,
      requestId: hookTurn.requestId
    })
  }

  private findClaim(ptyId: string, generation: number, requestId: string): SettledTurnClaim | null {
    return (
      this.claimsByPty
        .get(ptyId)
        ?.find(
          (claim): claim is SettledTurnClaim =>
            claim.value !== null && claim.generation === generation && claim.requestId === requestId
        ) ?? null
    )
  }

  private claimOwner(ptyId: string, claim: SettledTurnClaim): string | null {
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

  private recordClaim(ptyId: string, claim: SettledTurnClaim): void {
    const claims = this.claimsByPty.get(ptyId) ?? []
    const existing = claims.findIndex(
      (candidate) =>
        candidate.generation === claim.generation &&
        candidate.kind === claim.kind &&
        candidate.value === claim.value
    )
    if (existing === -1) {
      claims.push(claim)
      // A registered request's claim is what keeps it settled once its own observer is gone.
      if (claims.length > REQUESTS_PER_PTY_LIMIT) {
        const index = claims.findIndex((candidate) => !this.isRegistered(ptyId, candidate))
        if (index !== -1) {
          claims.splice(index, 1)
        }
      }
    } else {
      claims[existing] = claim
    }
    this.claimsByPty.set(ptyId, claims)
  }

  private isRegistered(ptyId: string, claim: TurnStartClaim): boolean {
    return (this.requestsByPty.get(ptyId) ?? []).some(
      (candidate) =>
        candidate.generation === claim.generation && candidate.requestId === claim.requestId
    )
  }

  private claimedSequences(ptyId: string, generation: number): Set<number> {
    return new Set(
      (this.claimsByPty.get(ptyId) ?? []).flatMap((claim) =>
        claim.generation === generation && claim.kind === 'lifecycle' ? [claim.value] : []
      )
    )
  }

  private nextFreeSequence(baselineWorkingSequence: number, claimed: Set<number>): number {
    let sequence = baselineWorkingSequence + 1
    while (claimed.has(sequence)) {
      sequence += 1
    }
    return sequence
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
