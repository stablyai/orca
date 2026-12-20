import type {
  AgentSessionAccountKind,
  AgentSessionUnavailable
} from '../../../shared/agent-session/failures/agent-session-availability'
import { AgentModelCatalogUnavailableError } from './agent-model-catalog-unavailable'
import { isAgentSessionPreSpawnError } from '../agent-session-wire/providers/structured-agent-session-adapter-errors'

// Probes and Command lookups establish chat unavailability; live listings cannot replace it.

export const AGENT_MODEL_CATALOG_FAILURE_TTL_MS = 30_000
export const AGENT_MODEL_CATALOG_MAX_FAILURE_TTL_MS = 15 * 60_000
const MAX_TRACKED_FAILURE_BACKOFFS = 256

/** A chat here would be refused the same way, so a read says why instead of listing nothing. */
export function agentModelCatalogCommandRefusal(error: unknown): AgentSessionUnavailable | null {
  return isAgentSessionPreSpawnError(error) && error.reason === 'agentCommandNotRunnable'
    ? { reason: error.reason }
    : null
}

export function agentModelCatalogProbeUnavailability(
  error: unknown
): AgentSessionUnavailable | null {
  return error instanceof AgentModelCatalogUnavailableError
    ? error.unavailable
    : agentModelCatalogCommandRefusal(error)
}

/** Cancelled or folderless probes establish nothing about account health and are not cached. */
export class AgentModelCatalogListingStoppedError extends Error {}

export type AgentModelCatalogFailure = {
  /** Hash keys omit the agent name; retain it for agent-wide expiration. */
  agent?: string
  detail: string
  failedAt: number
  holdMs?: number
  expired?: true
  unavailable?: AgentSessionUnavailable
}

export class AgentModelCatalogFailures {
  private readonly failures = new Map<string, AgentModelCatalogFailure>()
  private readonly consecutiveFailures = new Map<string, { agent: string; count: number }>()
  private clearSeq = 0
  private readonly notSignedInClearedAt = new Map<string, number>()

  constructor(private readonly now: () => number) {}

  get(fingerprint: string): AgentModelCatalogFailure | null {
    return this.failures.get(fingerprint) ?? null
  }

  /** Inside its TTL. An expired reason stays readable until the next probe replaces it, so a read
   *  can still serve it while the probe that re-derives it runs; an expired plain failure dies. */
  detail(fingerprint: string): string | null {
    return this.isActive(fingerprint) ? (this.get(fingerprint)?.detail ?? null) : null
  }

  unavailableDue(fingerprint: string): boolean {
    return this.get(fingerprint)?.unavailable !== undefined && !this.isActive(fingerprint)
  }

  isActive(fingerprint: string): boolean {
    const failure = this.failures.get(fingerprint)
    if (!failure) {
      return false
    }
    const holdMs = failure.holdMs ?? AGENT_MODEL_CATALOG_FAILURE_TTL_MS
    const age = this.now() - failure.failedAt
    if (age >= 0 && age < holdMs) {
      return true
    }
    if (!failure.unavailable) {
      this.failures.delete(fingerprint)
    }
    return false
  }

  expireAgent(agent: string): void {
    for (const [fingerprint, failure] of this.failures) {
      if (failure.agent === agent) {
        this.expire(fingerprint)
      }
    }
    for (const [fingerprint, tracked] of this.consecutiveFailures) {
      if (tracked.agent === agent) {
        this.consecutiveFailures.delete(fingerprint)
      }
    }
  }

  /** Reprobe held unavailability on next read; discard ordinary failures. */
  expire(fingerprint: string): void {
    this.consecutiveFailures.delete(fingerprint)
    const failure = this.failures.get(fingerprint)
    if (failure?.unavailable) {
      failure.failedAt = this.now() - (failure.holdMs ?? AGENT_MODEL_CATALOG_FAILURE_TTL_MS)
      failure.expired = true
    } else {
      this.failures.delete(fingerprint)
    }
  }

  /** Drop held unavailability whose cause was explicitly fixed (e.g. sign-in or auth switch). */
  clearUnavailable(fingerprint: string, reason?: AgentSessionUnavailable['reason']): void {
    const failure = this.failures.get(fingerprint)
    if (failure?.unavailable && (reason === undefined || failure.unavailable.reason === reason)) {
      this.failures.delete(fingerprint)
      this.consecutiveFailures.delete(fingerprint)
    }
  }

  clearAgentUnavailable(
    agent: string,
    reason?: AgentSessionUnavailable['reason'],
    account?: AgentSessionAccountKind
  ): string[] {
    // Only account-scoped sign-in clears fence pre-sign-in probes; provider-wide observations (account === undefined) stay failure-clearing only.
    if (account !== undefined && (reason === undefined || reason === 'notSignedIn')) {
      this.clearSeq += 1
      this.notSignedInClearedAt.set(`${agent}:${account}`, this.clearSeq)
    }
    const cleared: string[] = []
    for (const [fingerprint, failure] of this.failures) {
      if (
        failure.agent === agent &&
        failure.unavailable &&
        (reason === undefined || failure.unavailable.reason === reason) &&
        (account === undefined ||
          (failure.unavailable.reason === 'notSignedIn' && failure.unavailable.account === account))
      ) {
        this.failures.delete(fingerprint)
        this.consecutiveFailures.delete(fingerprint)
        cleared.push(fingerprint)
      }
    }
    return cleared
  }

  /** Ignore stale `notSignedIn` verdicts from probes started before that account's sign-in clear. */
  guardRefresh<
    TArgs extends [string, string, { unavailable?: AgentSessionUnavailable }, ...unknown[]],
    TResult
  >(
    agent: string,
    fingerprint: string,
    entries: ReadonlyMap<string, unknown>,
    dueEntries: Set<string>,
    partialAttempts: Map<string, unknown>,
    probeFailed: (fingerprint: string, agent: string, error: unknown) => void,
    writeSuccess: (...args: TArgs) => TResult
  ): {
    started: () => void
    failed: (error: unknown) => void
    writeSuccess: (...args: TArgs) => TResult | null
  } {
    let startedSeq = this.clearSeq
    const isStale = (unavailable: AgentSessionUnavailable | undefined): boolean => {
      if (unavailable?.reason !== 'notSignedIn' || !unavailable.account) {
        return false
      }
      const accountCleared = this.notSignedInClearedAt.get(`${agent}:${unavailable.account}`) ?? 0
      return startedSeq < accountCleared
    }
    const markDue = (): void => {
      if (entries.has(fingerprint)) {
        dueEntries.add(fingerprint)
      }
      partialAttempts.delete(fingerprint)
    }
    return {
      started: () => {
        startedSeq = this.clearSeq
      },
      failed: (error) => {
        markDue()
        if (isStale(agentModelCatalogProbeUnavailability(error) ?? undefined)) {
          return
        }
        probeFailed(fingerprint, agent, error)
      },
      writeSuccess: (...args) => {
        if (isStale(args[2].unavailable)) {
          markDue()
          return null
        }
        return writeSuccess(...args)
      }
    }
  }

  /** Newest unexpired `notSignedIn` timestamp for `agent` and `account`, or null. */
  latestNotSignedInAt(
    agent: string,
    account: AgentSessionAccountKind,
    activeOnly = false
  ): number | null {
    let latest: number | null = null
    for (const [fingerprint, failure] of this.failures) {
      if (
        failure.expired ||
        failure.agent !== agent ||
        failure.unavailable?.reason !== 'notSignedIn' ||
        failure.unavailable.account !== account
      ) {
        continue
      }
      if (activeOnly && !this.isActive(fingerprint)) {
        continue
      }
      if (latest === null || failure.failedAt > latest) {
        latest = failure.failedAt
      }
    }
    return latest
  }

  /** Only probes replace chat-unavailability verdicts; successful live listings cannot clear them. */
  listed(
    fingerprint: string,
    agent: string,
    origin: 'live-session' | 'probe',
    unavailable: AgentSessionUnavailable | undefined
  ): void {
    if (origin !== 'probe' && this.failures.get(fingerprint)?.unavailable) {
      return
    }
    this.failures.delete(fingerprint)
    this.consecutiveFailures.delete(fingerprint)
    if (origin === 'probe' && unavailable) {
      this.probeFailed(fingerprint, agent, new AgentModelCatalogUnavailableError(unavailable))
    }
  }

  /** Failed probes replace prior verdicts; only a reason a chat start would give is held. */
  probeFailed(fingerprint: string, agent: string, error: unknown): void {
    const unavailable = agentModelCatalogProbeUnavailability(error)
    let holdMs = AGENT_MODEL_CATALOG_FAILURE_TTL_MS
    if (unavailable) {
      this.consecutiveFailures.delete(fingerprint)
    } else {
      const count = (this.consecutiveFailures.get(fingerprint)?.count ?? 0) + 1
      this.consecutiveFailures.delete(fingerprint)
      this.consecutiveFailures.set(fingerprint, { agent, count })
      while (this.consecutiveFailures.size > MAX_TRACKED_FAILURE_BACKOFFS) {
        const oldest = this.consecutiveFailures.keys().next().value
        if (oldest !== undefined) {
          this.consecutiveFailures.delete(oldest)
        }
      }
      holdMs = Math.min(
        AGENT_MODEL_CATALOG_FAILURE_TTL_MS * 2 ** Math.min(count - 1, 10),
        AGENT_MODEL_CATALOG_MAX_FAILURE_TTL_MS
      )
    }
    this.failures.set(fingerprint, {
      agent,
      detail: error instanceof Error ? error.message : String(error),
      failedAt: this.now(),
      ...(holdMs !== AGENT_MODEL_CATALOG_FAILURE_TTL_MS ? { holdMs } : {}),
      ...(unavailable ? { unavailable } : {})
    })
  }
}
