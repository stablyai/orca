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
  uniqueMatch?: boolean
}

type HookStart = {
  generation: number
  at: number
  owner?: RegisteredRequest
  paired?: boolean
  promptHash?: string
}

function reserveHookStart(
  requests: RegisteredRequest[],
  start: HookStart,
  claims?: TurnStartClaim[]
): void {
  if (!start.promptHash || start.paired) {
    return
  }
  const eligible = requests.filter(
    (request) =>
      request.generation === start.generation &&
      start.at > (request.baselineExplicitWorkingStartedAt ?? 0) &&
      request.hookStart === undefined
  )
  const matches = eligible.filter((request) => request.promptHash === start.promptHash)
  const owner = matches[0]
  if (!owner) {
    return
  }
  // A title can settle one of two identical sends before that turn's hook arrives.
  const title = claims?.find(
    (claim) =>
      claim.generation === start.generation &&
      claim.unpairedPromptHash === start.promptHash &&
      claim.value > owner.baselineWorkingSequence
  )
  if (title) {
    title.unpairedPromptHash = undefined
    start.paired = true
    return
  }
  owner.hookStart = start.at
  owner.uniqueMatch = matches.length === 1 && eligible.every((request) => request.promptHash)
  start.owner = owner
}

type TurnStartClaim = {
  generation: number
  kind: 'hook' | 'lifecycle'
  /** Hook turn-start timestamp, or the lifecycle working sequence the turn was attributed to. */
  value: number
  requestId: string
  unpairedPromptHash?: string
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
    if (this.requestsByPty.get(ptyId)?.some((request) => request.hookStart === undefined)) {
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
      reserveHookStart(requests, start, this.claimsByPty.get(ptyId))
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
      !hook.owner ||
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
    const promptHash = submittedPromptDigest(prompt)
    requests.push({ ...request, promptHash })
    // A hook arriving during Enter can become ambiguous when this request registers.
    const last = this.latestHookByPty.get(ptyId)
    if (
      last?.generation === request.generation &&
      last.at > (request.baselineExplicitWorkingStartedAt ?? 0)
    ) {
      if (!last.owner) {
        reserveHookStart(requests, last, this.claimsByPty.get(ptyId))
      } else if (!promptHash || last.promptHash === promptHash) {
        last.owner.uniqueMatch = false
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
    const requests = this.requestsByPty.get(ptyId) ?? []
    const request = requests.find(
      (candidate) => candidate.generation === generation && candidate.requestId === requestId
    )
    // Restart-restored receipts lack registrations; keep queued rather than claim an unrelated turn.
    if (
      !request ||
      !isTurnStartAfterBaseline(evidence, request) ||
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
      if (evidence.requirePromptMatch && !request.uniqueMatch) {
        return false
      }
      if (request.hookStart === undefined) {
        // Without a match, only a live watch can consume the oldest unreserved request.
        const hook = this.latestHookByPty.get(ptyId)
        if (!hook || hook.paired || hook.owner || hook.at !== evidence.workingStartedAt) {
          return false
        }
        const first = requests.find(
          (candidate) =>
            candidate.generation === generation &&
            candidate.hookStart === undefined &&
            isTurnStartAfterBaseline(evidence, candidate)
        )
        if (first !== request) {
          return false
        }
        hook.owner = request
      } else if (request.hookStart > evidence.workingStartedAt) {
        return false
      }
      claim = {
        generation,
        kind: 'hook',
        value: request.hookStart ?? evidence.workingStartedAt,
        requestId
      }
    }
    if (!claim || !this.tryClaim(ptyId, claim)) {
      return false
    }
    if (claim.kind === 'lifecycle' && request.hookStart === undefined) {
      claim.unpairedPromptHash = request.promptHash
    }
    this.forget(ptyId, generation, requestId)
    return true
  }

  private allocateLifecycleClaims(
    ptyId: string,
    generation: number,
    evidence: Extract<AgentPromptTurnStartEvidence, { kind: 'lifecycle' }>
  ): void {
    const claimed = new Set(
      (this.claimsByPty.get(ptyId) ?? [])
        .filter((claim) => claim.generation === generation && claim.kind === 'lifecycle')
        .map((claim) => claim.value)
    )
    for (const candidate of this.requestsByPty.get(ptyId) ?? []) {
      const { requestId, baselineWorkingSequence } = candidate
      if (candidate.generation !== generation || this.findClaim(ptyId, generation, requestId)) {
        continue
      }
      let value = baselineWorkingSequence + 1
      while (claimed.has(value)) {
        value += 1
      }
      if (value <= evidence.workingSequence) {
        this.tryClaim(ptyId, { generation, kind: 'lifecycle', value, requestId })
        claimed.add(value)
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
}

function isTurnStartAfterBaseline(
  evidence: AgentPromptTurnStartEvidence,
  baseline: { baselineWorkingSequence: number; baselineExplicitWorkingStartedAt: number | null }
): boolean {
  return evidence.kind === 'lifecycle'
    ? evidence.workingSequence > baseline.baselineWorkingSequence
    : evidence.workingStartedAt > (baseline.baselineExplicitWorkingStartedAt ?? 0)
}
