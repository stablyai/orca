import {
  StorageAdmissionError,
  sameExecutionIdentity,
  type StorageAdmissionAdmittedDecision,
  type StorageAdmissionDecision,
  type StorageAdmissionPlan
} from './storage-admission-contract'
import { computeOutputPlanDigest, createDeniedDecision } from './storage-admission-validation'

const MAX_CACHE_ENTRIES = 256

export class StorageAdmissionAttemptCache {
  private readonly entries = new Map<string, StorageAdmissionAdmittedDecision>()

  get(
    plan: StorageAdmissionPlan,
    outputPlanDigest: string,
    nowMs = performance.now()
  ): StorageAdmissionAdmittedDecision | null {
    const cached = this.entries.get(plan.attemptId)
    if (!cached) {
      return null
    }
    if (nowMs >= cached.monotonicExpiresAtMs) {
      this.entries.delete(plan.attemptId)
      return null
    }
    if (
      cached.attemptId !== plan.attemptId ||
      cached.agent !== plan.agent ||
      cached.launchClass !== plan.launchClass ||
      cached.route !== plan.route ||
      cached.outputPlanDigest !== outputPlanDigest ||
      !sameExecutionIdentity(cached.executionIdentity, plan.executionIdentity)
    ) {
      return null
    }
    return cached
  }

  set(decision: StorageAdmissionAdmittedDecision): void {
    if (this.entries.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.entries.keys().next().value
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey)
      }
    }
    this.entries.set(decision.attemptId, decision)
  }

  clear(): void {
    this.entries.clear()
  }
}

export function isAdmittedDecisionValidForPlan(
  decision: { status: string } & Partial<StorageAdmissionAdmittedDecision>,
  plan: StorageAdmissionPlan,
  nowMs = performance.now()
): decision is StorageAdmissionAdmittedDecision {
  if (
    decision.status !== 'admitted' ||
    typeof decision.attemptId !== 'string' ||
    decision.attemptId.length === 0 ||
    decision.attemptId.includes('\0') ||
    !decision.executionIdentity ||
    typeof decision.monotonicExpiresAtMs !== 'number'
  ) {
    return false
  }
  return (
    decision.attemptId === plan.attemptId &&
    decision.agent === plan.agent &&
    decision.launchClass === plan.launchClass &&
    decision.route === plan.route &&
    decision.outputPlanDigest === computeOutputPlanDigest(plan) &&
    sameExecutionIdentity(decision.executionIdentity, plan.executionIdentity) &&
    nowMs < decision.monotonicExpiresAtMs
  )
}

export function assertStorageAdmissionDecisionValidForSpawn(
  decision: StorageAdmissionDecision,
  plan: StorageAdmissionPlan,
  signal?: AbortSignal,
  nowMs = performance.now(),
  actualCwd?: string
): void {
  if (signal?.aborted) {
    throw new StorageAdmissionError(
      createDeniedDecision(plan, 'canceled', 'Storage admission canceled before spawn')
    )
  }
  if (decision.status === 'denied') {
    throw new StorageAdmissionError(decision)
  }
  if (decision.status !== 'admitted') {
    return
  }
  if (nowMs >= decision.monotonicExpiresAtMs) {
    throw new StorageAdmissionError(
      createDeniedDecision(plan, 'deadline_exceeded', 'Storage admission expired before spawn')
    )
  }
  if (!isAdmittedDecisionValidForPlan(decision, plan, nowMs)) {
    throw new StorageAdmissionError(
      createDeniedDecision(
        plan,
        'attempt_mismatch',
        'Storage admission decision no longer matches launch attempt'
      )
    )
  }
  if (actualCwd !== undefined && actualCwd !== decision.canonicalCwd) {
    throw new StorageAdmissionError(
      createDeniedDecision(
        plan,
        'invalid_root_path',
        'Spawn cwd does not match admitted canonical cwd'
      )
    )
  }
}
