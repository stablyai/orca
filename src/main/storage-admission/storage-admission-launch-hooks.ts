import { randomUUID } from 'node:crypto'
import {
  DEFAULT_STORAGE_ADMISSION_DEADLINE_MS,
  StorageAdmissionError,
  currentExecutionIdentity,
  resolvePlanAgentId,
  type StorageAdmissionAdmittedDecision,
  type StorageAdmissionDecision,
  type StorageAdmissionLaunchClass,
  type StorageAdmissionPlan,
  type StorageAdmissionRoute
} from './storage-admission-contract'
import {
  applyStorageAdmissionToSpec,
  classifyStorageAdmissionLaunch,
  collectKnownOutputDestinations,
  createDeniedDecision,
  mergeCanonicalEnvPatch
} from './storage-admission-validation'
import { isHostStorageAdmissionConfiguredSync } from './storage-admission-policy'
import {
  assertStorageAdmissionDecisionValidForSpawn,
  evaluateStorageAdmission,
  type EvaluateStorageAdmissionOptions
} from './storage-admission-evaluator'

export type ProviderSpawnStorageAdmissionOptions = {
  attemptId?: string
  agent?: string
  route?: StorageAdmissionRoute
  launchClass?: StorageAdmissionLaunchClass
  decision?: StorageAdmissionDecision
  deadlineMs?: number
  deadlineAtMs?: number
  signal?: AbortSignal
  evaluateOptions?: EvaluateStorageAdmissionOptions
}

export function remainingStorageAdmissionBudgetMs(
  options?: Pick<ProviderSpawnStorageAdmissionOptions, 'deadlineMs' | 'deadlineAtMs'>
): number {
  const fromAbsolute =
    options?.deadlineAtMs !== undefined
      ? Math.max(0, options.deadlineAtMs - performance.now())
      : null
  const requested = options?.deadlineMs ?? DEFAULT_STORAGE_ADMISSION_DEADLINE_MS
  return fromAbsolute === null ? requested : Math.min(requested, fromAbsolute)
}

export function buildProviderStorageAdmissionPlan(
  spec: {
    command: string
    cwd: string
    env?: Record<string, string | undefined>
    explicitEnvKeys?: readonly string[]
  },
  route: StorageAdmissionRoute,
  admissionOptions?: ProviderSpawnStorageAdmissionOptions
): StorageAdmissionPlan {
  const cwd = spec.cwd
  return {
    attemptId: admissionOptions?.attemptId ?? `provider:${randomUUID()}`,
    targetHost: 'local',
    executionIdentity: currentExecutionIdentity('local'),
    launchClass:
      admissionOptions?.launchClass ??
      classifyStorageAdmissionLaunch({
        launchAgent: admissionOptions?.agent,
        command: spec.command,
        isManagedWorkspace: true
      }),
    route: admissionOptions?.route ?? route,
    agent: resolvePlanAgentId(admissionOptions?.agent, 'provider'),
    cwd,
    outputDestinations: collectKnownOutputDestinations(cwd, spec.env, spec.explicitEnvKeys)
  }
}

export function resolvePreAdmittedProviderSpec<
  T extends {
    command: string
    cwd: string
    env: Record<string, string | undefined>
    explicitEnvKeys?: readonly string[]
  }
>(
  spec: T,
  route: StorageAdmissionRoute,
  admissionOptions?: ProviderSpawnStorageAdmissionOptions
): {
  spec: T
  policyActive: boolean
  admittedDecision?: StorageAdmissionAdmittedDecision
  plan?: StorageAdmissionPlan
} {
  if (admissionOptions?.decision?.status === 'denied') {
    throw new StorageAdmissionError(admissionOptions.decision)
  }
  const hasExplicitEvaluation = admissionOptions?.evaluateOptions !== undefined
  const decision = admissionOptions?.decision
  if (decision?.status === 'admitted') {
    const plan = buildProviderStorageAdmissionPlan(spec, route, admissionOptions)
    if (
      typeof admissionOptions?.attemptId !== 'string' ||
      admissionOptions.attemptId.length === 0 ||
      admissionOptions.attemptId.includes('\0')
    ) {
      throw new StorageAdmissionError(
        createDeniedDecision(
          plan,
          'attempt_mismatch',
          'Reused storage admission decision requires a valid attemptId binding'
        )
      )
    }
    assertStorageAdmissionDecisionValidForSpawn(
      decision,
      plan,
      admissionOptions.signal,
      performance.now()
    )
    return {
      spec: applyStorageAdmissionToSpec(spec, decision),
      policyActive: false,
      admittedDecision: decision,
      plan
    }
  }
  // Never let a caller-supplied `disabled` decision suppress the host's current policy state.
  const policyActive = hasExplicitEvaluation || isHostStorageAdmissionConfiguredSync()
  return { spec, policyActive }
}

export type PtyLaunchAdmissionInput = {
  route: 'pty-ipc' | 'pty-runtime'
  sessionId?: string
  launchAgent?: string
  command?: string
  shellArgs?: readonly string[]
  isResumeOrRestore: boolean
  isManagedWorkspace: boolean
  trustedRecoveryShell?: boolean
  cwd: string
  env: Record<string, string | undefined>
  explicitEnvKeys?: readonly string[]
  signal?: AbortSignal
  deadlineMs?: number
  evaluateOptions?: EvaluateStorageAdmissionOptions
}

export type PtyLaunchAdmissionResult = {
  cwd: string
  env: Record<string, string>
  attemptId?: string
  deadlineAtMs?: number
  decision?: StorageAdmissionDecision
}

/**
 * Shared IPC/runtime PTY admission gate. Truly zero-overhead (no UUID, identity, or plan
 * allocation) when the host has no storage admission configured and no explicit test options.
 */
export async function admitPtyLaunchOptions(
  input: Omit<PtyLaunchAdmissionInput, 'env'> & { env: Record<string, string> }
): Promise<PtyLaunchAdmissionResult> {
  if (!input.evaluateOptions && !isHostStorageAdmissionConfiguredSync()) {
    return { cwd: input.cwd, env: input.env }
  }
  const budgetMs = input.deadlineMs ?? DEFAULT_STORAGE_ADMISSION_DEADLINE_MS
  const deadlineAtMs = performance.now() + budgetMs
  const attemptId = `${input.route}:${input.sessionId ?? randomUUID()}`
  const plan: StorageAdmissionPlan = {
    attemptId,
    targetHost: 'local',
    executionIdentity: currentExecutionIdentity('local'),
    launchClass: classifyStorageAdmissionLaunch({
      launchAgent: input.launchAgent,
      command: input.command,
      shellArgs: input.shellArgs,
      isResumeOrRestore: input.isResumeOrRestore,
      isManagedWorkspace: input.isManagedWorkspace,
      trustedRecoveryShell: input.trustedRecoveryShell
    }),
    route: input.route,
    agent: resolvePlanAgentId(input.launchAgent, 'shell'),
    cwd: input.cwd,
    outputDestinations: collectKnownOutputDestinations(input.cwd, input.env, input.explicitEnvKeys)
  }
  const decision = await evaluateStorageAdmission(plan, {
    deadlineMs: budgetMs,
    ...(input.signal ? { signal: input.signal } : {}),
    ...input.evaluateOptions
  })
  if (decision.status === 'denied') {
    throw new StorageAdmissionError(decision)
  }
  if (decision.status === 'admitted') {
    return {
      cwd: decision.canonicalCwd,
      env: mergeCanonicalEnvPatch(input.env, decision.envPatch) as Record<string, string>,
      attemptId,
      deadlineAtMs,
      decision
    }
  }
  return { cwd: input.cwd, env: input.env, attemptId, deadlineAtMs, decision }
}

export async function admitProviderRelaySpec<
  T extends {
    command: string
    cwd: string
    env: Record<string, string | undefined>
    explicitEnvKeys?: readonly string[]
  }
>(
  spec: T,
  chatKey: string,
  agent: unknown,
  options?: Pick<ProviderSpawnStorageAdmissionOptions, 'signal' | 'deadlineMs' | 'evaluateOptions'>
): Promise<ProviderSpawnStorageAdmissionOptions | undefined> {
  if (!options?.evaluateOptions && !isHostStorageAdmissionConfiguredSync()) {
    return undefined
  }
  const budgetMs = options?.deadlineMs ?? DEFAULT_STORAGE_ADMISSION_DEADLINE_MS
  const deadlineAtMs = performance.now() + budgetMs
  const attemptId = `relay:${chatKey}:${randomUUID()}`
  const agentName = typeof agent === 'string' ? agent : undefined
  const launchClass = classifyStorageAdmissionLaunch({
    launchAgent: agentName,
    command: spec.command,
    isManagedWorkspace: true
  })
  const resolvedAgent = resolvePlanAgentId(agentName, 'provider')
  const plan: StorageAdmissionPlan = {
    attemptId,
    targetHost: 'local',
    executionIdentity: currentExecutionIdentity('local'),
    launchClass,
    route: 'provider-relay',
    agent: resolvedAgent,
    cwd: spec.cwd,
    outputDestinations: collectKnownOutputDestinations(spec.cwd, spec.env, spec.explicitEnvKeys)
  }
  const decision = await evaluateStorageAdmission(plan, {
    deadlineMs: budgetMs,
    ...(options?.signal ? { signal: options.signal } : {}),
    ...options?.evaluateOptions
  })
  if (decision.status === 'denied') {
    throw new StorageAdmissionError(decision)
  }
  if (decision.status === 'disabled') {
    return undefined
  }
  return {
    attemptId,
    agent: resolvedAgent,
    route: 'provider-relay',
    launchClass,
    decision,
    deadlineAtMs,
    ...(options?.signal ? { signal: options.signal } : {})
  }
}
