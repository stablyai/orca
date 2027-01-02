import type {
  AgentSessionAccountKind,
  AgentSessionUnavailable
} from '../../../shared/agent-session/failures/agent-session-availability'
import { errorMessage } from '../../../shared/errors/error-message'
import { AgentModelCatalogUnavailableError } from './agent-model-catalog-unavailable'
import { AgentModelCatalogProbeError } from './agent-model-catalog-probe-runner'
import { providerExecutableMissing } from '../../provider-process/provider-executable-missing'
import { isAgentSessionPreSpawnError } from '../agent-session-wire/providers/structured-agent-session-adapter-errors'

// Probes and Command lookups establish chat unavailability; live listings cannot replace it.

export const AGENT_MODEL_CATALOG_FAILURE_TTL_MS = 30_000
const AGENT_MODEL_CATALOG_MAX_FAILURE_TTL_MS = 15 * 60_000
const MAX_TRACKED_FAILURE_BACKOFFS = 256

/** A chat here would be refused the same way, so a read says why instead of listing nothing. */
export function agentModelCatalogCommandRefusal(error: unknown): AgentSessionUnavailable | null {
  return isAgentSessionPreSpawnError(error) && error.reason === 'agentCommandNotRunnable'
    ? { reason: error.reason }
    : null
}

function probeExecutableMissing(error: unknown): boolean {
  return (
    providerExecutableMissing(error) ||
    (error instanceof AgentModelCatalogProbeError && error.executableMissing)
  )
}

export function agentModelCatalogProbeUnavailability(
  error: unknown
): AgentSessionUnavailable | null {
  if (error instanceof AgentModelCatalogUnavailableError) {
    return error.unavailable
  }
  const refusal = agentModelCatalogCommandRefusal(error)
  if (refusal) {
    return refusal
  }
  return probeExecutableMissing(error) ? { reason: 'cliMissing' } : null
}

/** Cancelled or folderless probes establish nothing about account health and are not cached. */
export class AgentModelCatalogListingStoppedError extends Error {}

/** The agent put this listing off, and would again if asked right away. */
export class AgentModelCatalogListingDeferredError extends Error {}

export type AgentModelCatalogFailure = {
  /** Hash keys omit the agent name; retain it for agent-wide expiration. */
  agent?: string
  detail: string
  failedAt: number
  holdMs?: number
  expired?: true
  timedOut?: true
  unavailable?: AgentSessionUnavailable
}

export class AgentModelCatalogFailures {
  private readonly failures = new Map<string, AgentModelCatalogFailure>()
  private readonly consecutiveFailures = new Map<string, { agent: string; count: number }>()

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

  clearAgentUnavailable(agent: string, reason?: AgentSessionUnavailable['reason']): void {
    for (const [fingerprint, failure] of this.failures) {
      if (
        failure.agent === agent &&
        failure.unavailable &&
        (reason === undefined || failure.unavailable.reason === reason)
      ) {
        this.failures.delete(fingerprint)
        this.consecutiveFailures.delete(fingerprint)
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
    const timedOut = error instanceof AgentModelCatalogProbeError && error.reason === 'timeout'
    let holdMs = AGENT_MODEL_CATALOG_FAILURE_TTL_MS
    // Each recheck of a missing CLI spawns a login shell; an install changes its inputs, ending the hold.
    if (unavailable && !probeExecutableMissing(error)) {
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
      detail: errorMessage(error),
      failedAt: this.now(),
      ...(holdMs !== AGENT_MODEL_CATALOG_FAILURE_TTL_MS ? { holdMs } : {}),
      ...(timedOut ? { timedOut: true } : {}),
      ...(unavailable ? { unavailable } : {})
    })
  }
}
