import {
  DEFAULT_STORAGE_ADMISSION_ENV_MAPPINGS,
  type StorageAdmissionAdapterResult,
  type StorageAdmissionAdmittedDecision,
  type StorageAdmissionDeniedDecision,
  type StorageAdmissionPlan
} from './storage-admission-contract'
import {
  buildCanonicalEnvPatch,
  isValidCanonicalAbsolutePath,
  validateCanonicalRoots
} from './storage-admission-validation'
import type { StorageAdmissionHostPolicy } from './storage-admission-policy'

function identityMatchesPartial(
  expected: StorageAdmissionPlan['executionIdentity'],
  actual: Partial<StorageAdmissionPlan['executionIdentity']> | undefined
): boolean {
  if (!actual) {
    return true
  }
  return (
    (actual.uid === undefined || actual.uid === expected.uid) &&
    (actual.gid === undefined || actual.gid === expected.gid) &&
    (actual.hostId === undefined || actual.hostId === expected.hostId) &&
    (actual.processPid === undefined || actual.processPid === expected.processPid)
  )
}

export function validateAdapterResult(
  plan: StorageAdmissionPlan,
  policy: StorageAdmissionHostPolicy,
  adapterValue: StorageAdmissionAdapterResult,
  outputPlanDigest: string,
  deadlineAtMs: number
):
  | { ok: true; decision: StorageAdmissionAdmittedDecision }
  | { ok: false; code: StorageAdmissionDeniedDecision['code']; safeReason: string } {
  if (typeof adapterValue !== 'object' || adapterValue === null || Array.isArray(adapterValue)) {
    return {
      ok: false,
      code: 'malformed_response',
      safeReason: 'Storage admission adapter returned non-object result'
    }
  }
  if (adapterValue.status === 'denied') {
    return { ok: false, code: adapterValue.code, safeReason: adapterValue.safeReason }
  }
  if (adapterValue.status !== 'admitted') {
    return {
      ok: false,
      code: 'malformed_response',
      safeReason: 'Storage admission adapter returned unknown status'
    }
  }
  if (adapterValue.agent !== undefined && adapterValue.agent !== plan.agent) {
    return {
      ok: false,
      code: 'identity_mismatch',
      safeReason: 'Storage admission agent identity mismatch'
    }
  }
  if (!identityMatchesPartial(plan.executionIdentity, adapterValue.executionIdentity)) {
    return {
      ok: false,
      code: 'identity_mismatch',
      safeReason: 'Storage admission execution identity mismatch'
    }
  }
  const validatedRoots = validateCanonicalRoots(adapterValue.canonicalRoots)
  if (!validatedRoots.ok) {
    return { ok: false, code: validatedRoots.code, safeReason: validatedRoots.safeReason }
  }
  const canonicalCwd =
    adapterValue.canonicalCwd === undefined
      ? validatedRoots.roots.workspace
      : adapterValue.canonicalCwd
  if (!isValidCanonicalAbsolutePath(canonicalCwd)) {
    return {
      ok: false,
      code: 'invalid_root_path',
      safeReason: 'Storage admission canonical cwd is invalid'
    }
  }
  return {
    ok: true,
    decision: {
      status: 'admitted',
      attemptId: plan.attemptId,
      executionIdentity: { ...plan.executionIdentity },
      launchClass: plan.launchClass,
      route: plan.route,
      agent: plan.agent,
      outputPlanDigest,
      canonicalCwd,
      canonicalRoots: validatedRoots.roots,
      envPatch: buildCanonicalEnvPatch(
        validatedRoots.roots,
        policy.envMappings ?? DEFAULT_STORAGE_ADMISSION_ENV_MAPPINGS
      ),
      decidedAtMs: Date.now(),
      monotonicExpiresAtMs: deadlineAtMs
    }
  }
}

export type BoundedOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; code: 'deadline_exceeded' | 'canceled' | 'adapter_error'; reason: string }

const TERMINATION_WAIT_GRACE_MS = 600

export function runBounded<T>(
  work: (signal: AbortSignal, remainingMs: () => number) => Promise<T>,
  budgetMs: number,
  deadlineAtMs: number,
  callerSignal?: AbortSignal,
  failureReason = 'Storage admission adapter threw unexpectedly'
): Promise<BoundedOutcome<T>> {
  const remainingMs = (): number => Math.max(0, deadlineAtMs - performance.now())
  const localController = new AbortController()
  const onCallerAbort = (): void => localController.abort()
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true })

  return new Promise<BoundedOutcome<T>>((resolve) => {
    let timer: NodeJS.Timeout | undefined
    let graceTimer: NodeJS.Timeout | undefined
    let lockedOutcome: BoundedOutcome<T> | undefined
    let workSettled = false
    let resolved = false

    const resolveOnce = (outcome: BoundedOutcome<T>): void => {
      if (resolved) {
        return
      }
      resolved = true
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      if (graceTimer) {
        clearTimeout(graceTimer)
        graceTimer = undefined
      }
      callerSignal?.removeEventListener('abort', onCallerAbort)
      resolve(outcome)
    }

    const abortAndAwaitCleanup = (outcome: BoundedOutcome<T>): void => {
      if (lockedOutcome) {
        return
      }
      lockedOutcome = outcome
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      if (workSettled) {
        resolveOnce(outcome)
        return
      }
      graceTimer = setTimeout(() => resolveOnce(outcome), TERMINATION_WAIT_GRACE_MS)
      graceTimer.unref()
      localController.abort()
    }

    if (callerSignal?.aborted) {
      localController.abort()
      resolveOnce({ ok: false, code: 'canceled', reason: 'Storage admission canceled' })
      return
    }
    const onAbort = (): void =>
      abortAndAwaitCleanup({
        ok: false,
        code: 'canceled',
        reason: 'Storage admission canceled during evaluation'
      })
    localController.signal.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(
      () => {
        abortAndAwaitCleanup({
          ok: false,
          code: 'deadline_exceeded',
          reason: `Storage admission exceeded ${Math.ceil(budgetMs)}ms deadline`
        })
      },
      Math.max(1, Math.ceil(budgetMs))
    )
    timer.unref()

    Promise.resolve()
      .then(() => work(localController.signal, remainingMs))
      .then(
        (value) => {
          workSettled = true
          localController.signal.removeEventListener('abort', onAbort)
          // Discard any late result after timeout/abort while ensuring cleanup finished.
          resolveOnce(lockedOutcome ?? { ok: true, value })
        },
        () => {
          workSettled = true
          localController.signal.removeEventListener('abort', onAbort)
          resolveOnce(lockedOutcome ?? { ok: false, code: 'adapter_error', reason: failureReason })
        }
      )
  })
}
