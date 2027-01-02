import {
  DEFAULT_STORAGE_ADMISSION_DEADLINE_MS,
  defaultStorageAdmissionLogger,
  isValidAgentId,
  type StorageAdmissionAdapter,
  type StorageAdmissionAdmittedDecision,
  type StorageAdmissionDecision,
  type StorageAdmissionDeniedDecision,
  type StorageAdmissionLogger,
  type StorageAdmissionPlan
} from './storage-admission-contract'
import {
  computeOutputPlanDigest,
  createDeniedDecision,
  createStorageAdmissionLogEvent
} from './storage-admission-validation'
import { StorageAdmissionAttemptCache } from './storage-admission-cache'
import { createHelperStorageAdmissionAdapter } from './helper-storage-admission-adapter'
import { createNativeStorageAdmissionAdapter } from './native-storage-admission-adapter'
import {
  loadHostStorageAdmissionPolicyAsync,
  type LoadedStorageAdmissionPolicy,
  type StorageAdmissionHostPolicy
} from './storage-admission-policy'
import { runBounded, validateAdapterResult } from './storage-admission-bounded-run'

export {
  StorageAdmissionAttemptCache,
  assertStorageAdmissionDecisionValidForSpawn,
  isAdmittedDecisionValidForPlan
} from './storage-admission-cache'

const defaultAttemptCache = new StorageAdmissionAttemptCache()

export function clearStorageAdmissionAttemptCacheForTests(): void {
  defaultAttemptCache.clear()
}

export type EvaluateStorageAdmissionOptions = {
  signal?: AbortSignal
  deadlineMs?: number
  loadedPolicy?: LoadedStorageAdmissionPolicy
  policy?: StorageAdmissionHostPolicy
  adapter?: StorageAdmissionAdapter
  cache?: StorageAdmissionAttemptCache
  logger?: StorageAdmissionLogger
}

function adapterForPolicy(policy: StorageAdmissionHostPolicy): StorageAdmissionAdapter {
  return policy.adapter.kind === 'helper'
    ? createHelperStorageAdmissionAdapter(policy.adapter)
    : createNativeStorageAdmissionAdapter(policy.adapter)
}

function logDecision(
  logger: StorageAdmissionLogger,
  plan: StorageAdmissionPlan,
  decision: StorageAdmissionAdmittedDecision | StorageAdmissionDeniedDecision
): void {
  try {
    logger(createStorageAdmissionLogEvent(plan, decision))
  } catch {
    // Logging must never affect admission outcomes.
  }
}

function denyAndLog(
  logger: StorageAdmissionLogger,
  plan: StorageAdmissionPlan,
  code: StorageAdmissionDeniedDecision['code'],
  safeReason: string
): StorageAdmissionDeniedDecision {
  const denied = createDeniedDecision(plan, code, safeReason)
  logDecision(logger, plan, denied)
  return denied
}

function validatePlanPreconditions(
  plan: StorageAdmissionPlan,
  logger: StorageAdmissionLogger,
  signal?: AbortSignal
): StorageAdmissionDeniedDecision | null {
  if (
    typeof plan.attemptId !== 'string' ||
    plan.attemptId.length === 0 ||
    plan.attemptId.includes('\0')
  ) {
    return denyAndLog(
      logger,
      plan,
      'attempt_mismatch',
      'Admission attempt ID is missing or invalid'
    )
  }
  if (!isValidAgentId(plan.agent)) {
    return denyAndLog(logger, plan, 'agent_id_invalid', 'Agent identifier failed validation')
  }
  if (signal?.aborted) {
    return denyAndLog(logger, plan, 'canceled', 'Storage admission canceled before evaluation')
  }
  return null
}

/**
 * Evaluates host-local storage admission with one bounded monotonic deadline (covering both
 * async policy loading and adapter checks) and cancellation safety.
 * Any error, timeout, cancellation, signal, malformed payload, or identity mismatch fails closed.
 */
export async function evaluateStorageAdmission(
  plan: StorageAdmissionPlan,
  options: EvaluateStorageAdmissionOptions = {}
): Promise<StorageAdmissionDecision> {
  const startedAtMs = performance.now()
  const logger = options.logger ?? defaultStorageAdmissionLogger
  const initialBudgetMs = options.deadlineMs ?? DEFAULT_STORAGE_ADMISSION_DEADLINE_MS
  if (!Number.isFinite(initialBudgetMs) || initialBudgetMs <= 0) {
    return denyAndLog(
      logger,
      plan,
      'deadline_exceeded',
      'Storage admission deadline already expired'
    )
  }
  const initialDeadlineAtMs = startedAtMs + initialBudgetMs

  let loadedPolicy: LoadedStorageAdmissionPolicy
  if (options.policy) {
    loadedPolicy = { status: 'enabled', policy: options.policy, path: '<injected>' }
  } else if (options.loadedPolicy) {
    loadedPolicy = options.loadedPolicy
  } else {
    const policyOutcome = await runBounded(
      (signal) => loadHostStorageAdmissionPolicyAsync(undefined, signal),
      initialBudgetMs,
      initialDeadlineAtMs,
      options.signal,
      'Storage admission policy load threw unexpectedly'
    )
    if (!policyOutcome.ok) {
      return denyAndLog(logger, plan, policyOutcome.code, policyOutcome.reason)
    }
    loadedPolicy = policyOutcome.value
  }

  if (loadedPolicy.status === 'disabled') {
    return { status: 'disabled' }
  }
  if (loadedPolicy.status === 'invalid') {
    return denyAndLog(logger, plan, 'policy_invalid', loadedPolicy.safeReason)
  }

  const preconditionDenial = validatePlanPreconditions(plan, logger, options.signal)
  if (preconditionDenial) {
    return preconditionDenial
  }
  const policy = loadedPolicy.policy
  if (plan.launchClass === 'control-recovery' && policy.allowControlRecoveryBypass) {
    return { status: 'disabled' }
  }
  const deadlineAtMs = Math.min(initialDeadlineAtMs, startedAtMs + policy.deadlineMs)
  const budgetMs = deadlineAtMs - performance.now()
  if (!Number.isFinite(budgetMs) || budgetMs <= 0) {
    return denyAndLog(
      logger,
      plan,
      'deadline_exceeded',
      'Storage admission deadline already expired'
    )
  }

  const cache = options.cache ?? defaultAttemptCache
  const outputPlanDigest = computeOutputPlanDigest(plan)
  const cached = cache.get(plan, outputPlanDigest, performance.now())
  if (cached) {
    return cached
  }

  const adapter = options.adapter ?? adapterForPolicy(policy)
  const rawResult = await runBounded(
    (signal, remainingMs) => adapter.evaluate(plan, signal, remainingMs()),
    budgetMs,
    deadlineAtMs,
    options.signal
  )
  if (!rawResult.ok) {
    return denyAndLog(logger, plan, rawResult.code, rawResult.reason)
  }
  if (options.signal?.aborted) {
    return denyAndLog(
      logger,
      plan,
      'canceled',
      'Storage admission canceled before applying decision'
    )
  }
  if (deadlineAtMs - performance.now() <= 0) {
    return denyAndLog(
      logger,
      plan,
      'deadline_exceeded',
      'Storage admission deadline expired before applying decision'
    )
  }
  const validated = validateAdapterResult(
    plan,
    policy,
    rawResult.value,
    outputPlanDigest,
    deadlineAtMs
  )
  if (!validated.ok) {
    return denyAndLog(logger, plan, validated.code, validated.safeReason)
  }
  cache.set(validated.decision)
  logDecision(logger, plan, validated.decision)
  return validated.decision
}
