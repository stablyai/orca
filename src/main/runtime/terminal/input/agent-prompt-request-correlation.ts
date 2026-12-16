import { submittedPromptDigest } from '../../../../shared/agent-hook-listener/submitted-prompt-digest'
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

type RegisteredRequest = AgentPromptRequestBaseline & {
  promptHash?: string
  hookStart?: number
  promptMatch?: 'unique' | 'ambiguous' | 'different'
}

type HookStart = {
  generation: number
  at: number
  owner?: RegisteredRequest
  paired?: boolean
  promptHash?: string
}

function awaitsHookStart(request: RegisteredRequest): boolean {
  return (
    request.hookStart === undefined ||
    (request.promptHash !== undefined &&
      (request.promptMatch === undefined || request.promptMatch === 'different'))
  )
}

function reserveHookStart(requests: RegisteredRequest[], start: HookStart): void {
  const eligible = requests.filter(
    (request) =>
      request.generation === start.generation &&
      start.at > (request.baselineExplicitWorkingStartedAt ?? 0) &&
      awaitsHookStart(request) &&
      // An unclaimed FIFO reservation can yield to that request's exact prompt.
      (request.hookStart === undefined || request.promptHash === start.promptHash)
  )
  const matches = start.promptHash
    ? eligible.filter((request) => request.promptHash === start.promptHash)
    : []
  const owner = matches[0] ?? eligible[0]
  if (owner) {
    owner.hookStart = start.at
    // A terminal-wide edge alone cannot prove a particular receipt after the agent went idle.
    if (matches.length) {
      owner.promptMatch =
        matches.length === 1 && eligible.every((request) => request.promptHash)
          ? 'unique'
          : 'ambiguous'
    } else if (start.promptHash && owner.promptHash) {
      owner.promptMatch = 'different'
    }
    start.owner = owner
  }
}

type TurnStartClaim = {
  generation: number
  kind: 'hook' | 'lifecycle'
  /** Hook turn-start timestamp, or the lifecycle working sequence the turn was attributed to. */
  value: number
  requestId: string
}

export class AgentPromptRequestCorrelation {
  private readonly requestsByPty = new Map<string, RegisteredRequest[]>()
  private readonly claimsByPty = new Map<string, TurnStartClaim[]>()
  private readonly latestHookByPty = new Map<string, HookStart>()
  private readonly awaitingHookPtys = new Set<string>()

  needsHookStart(ptyId?: string): boolean {
    return ptyId === undefined ? this.awaitingHookPtys.size > 0 : this.awaitingHookPtys.has(ptyId)
  }

  private updateHookInterest(ptyId: string): void {
    if (this.requestsByPty.get(ptyId)?.some(awaitsHookStart)) {
      this.awaitingHookPtys.add(ptyId)
    } else {
      this.awaitingHookPtys.delete(ptyId)
    }
  }

  // A caller may retry after its agent went idle. Reserve each start once, even without a watcher.
  observeHookStart(
    ptyId: string,
    generation: number,
    startedAt: number | null,
    promptHash?: string
  ): number | null {
    const prior = this.latestHookByPty.get(ptyId)
    const last = prior?.generation === generation ? prior.at : null
    if (startedAt === null || startedAt <= (last ?? 0)) {
      return last
    }
    const start: HookStart = { generation, at: startedAt, promptHash }
    this.latestHookByPty.set(ptyId, start)
    const requests = this.requestsByPty.get(ptyId)
    if (requests) {
      reserveHookStart(requests, start)
      this.updateHookInterest(ptyId)
    }
    return startedAt
  }

  // A title that follows a live hook must not confirm a second request for the same turn.
  pairTitle(ptyId: string, generation: number, sequence: number, startedAt: number): void {
    const hook = this.latestHookByPty.get(ptyId)
    if (
      hook?.generation !== generation ||
      hook.at !== startedAt ||
      hook.paired ||
      hook.owner?.promptMatch !== 'unique' ||
      hook.owner.baselineWorkingSequence >= sequence
    ) {
      return
    }
    hook.paired = true
    const claim: TurnStartClaim = {
      generation,
      kind: 'lifecycle',
      value: sequence,
      requestId: hook.owner.requestId
    }
    if (this.findClaim(ptyId, generation, claim.requestId)?.kind !== 'lifecycle') {
      this.tryClaim(ptyId, claim)
    }
  }

  register(ptyId: string, request: AgentPromptRequestBaseline, prompt?: string): void {
    const requests = this.requestsByPty.get(ptyId) ?? []
    const existing = requests.findIndex(
      (candidate) =>
        candidate.generation === request.generation && candidate.requestId === request.requestId
    )
    if (existing !== -1) {
      requests.splice(existing, 1)
    }
    requests.push({ ...request, promptHash: submittedPromptDigest(prompt) })
    // A hook can arrive between Enter and registration. Reconsider only an unclaimed reservation.
    const last = this.latestHookByPty.get(ptyId)
    if (
      last?.generation === request.generation &&
      last.at > (request.baselineExplicitWorkingStartedAt ?? 0)
    ) {
      const owner = requests.find(
        (candidate) => candidate.generation === last.generation && candidate.hookStart === last.at
      )
      if (owner) {
        owner.hookStart = undefined
        owner.promptMatch = undefined
      }
      if (owner || !last.owner) {
        reserveHookStart(requests, last)
      }
    }
    if (requests.length > REQUESTS_PER_PTY_LIMIT) {
      requests.splice(0, requests.length - REQUESTS_PER_PTY_LIMIT)
    }
    this.requestsByPty.set(ptyId, requests)
    this.updateHookInterest(ptyId)
  }

  forget(ptyId: string, generation: number, requestId: string): void {
    const requests = this.requestsByPty.get(ptyId)
    const index = requests?.findIndex(
      (candidate) => candidate.generation === generation && candidate.requestId === requestId
    )
    if (requests && index !== undefined && index !== -1) {
      requests.splice(index, 1)
      if (requests.length === 0) {
        this.requestsByPty.delete(ptyId)
      }
      this.updateHookInterest(ptyId)
    }
  }

  clearForPty(ptyId: string): void {
    this.requestsByPty.delete(ptyId)
    this.claimsByPty.delete(ptyId)
    this.latestHookByPty.delete(ptyId)
    this.awaitingHookPtys.delete(ptyId)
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
      this.observeHookStart(ptyId, generation, evidence.workingStartedAt)
      if (
        request.hookStart === undefined ||
        request.hookStart > evidence.workingStartedAt ||
        (request.hookStart < evidence.workingStartedAt && request.promptMatch === 'different') ||
        (evidence.requirePromptMatch && request.promptMatch !== 'unique')
      ) {
        return false
      }
      claim = { generation, kind: 'hook', value: request.hookStart, requestId }
    }
    if (!claim || !this.tryClaim(ptyId, claim)) {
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
        this.tryClaim(ptyId, claim)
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

  private tryClaim(ptyId: string, claim: TurnStartClaim): boolean {
    const claims = this.claimsByPty.get(ptyId) ?? []
    const owner = claims.find(
      (candidate) =>
        candidate.generation === claim.generation &&
        candidate.kind === claim.kind &&
        candidate.value === claim.value
    )
    if (owner) {
      return owner.requestId === claim.requestId
    }
    claims.push(claim)
    if (claims.length > REQUESTS_PER_PTY_LIMIT) {
      claims.shift()
    }
    this.claimsByPty.set(ptyId, claims)
    return true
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
