import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { recognizeAgentProcessFromCommandLine } from '../../shared/agent-status/process/agent-process-recognition'
import {
  DEFAULT_STORAGE_ADMISSION_ENV_MAPPINGS,
  STORAGE_ADMISSION_OUTPUT_KINDS,
  hasControlChars,
  isValidAgentId,
  sanitizeReason,
  type StorageAdmissionAdmittedDecision,
  type StorageAdmissionCanonicalRoots,
  type StorageAdmissionDenialCode,
  type StorageAdmissionDeniedDecision,
  type StorageAdmissionEnvMappings,
  type StorageAdmissionLaunchClass,
  type StorageAdmissionLogEvent,
  type StorageAdmissionOutputKind,
  type StorageAdmissionPlan
} from './storage-admission-contract'

const KNOWN_SHELL_WRAPPED_AGENT_RE =
  /(?:^|[\s;&|("'`])(?:claude|codex|gemini|aider|opencode|pi|qoder|hermes|cursor-agent)(?=$|[\s;&|)"'`])/i

function hasManagedAgentInCommand(command: string | undefined): boolean {
  if (!command) {
    return false
  }
  if (recognizeAgentProcessFromCommandLine(command) !== null) {
    return true
  }
  return KNOWN_SHELL_WRAPPED_AGENT_RE.test(command)
}

export type TrustedLaunchClassificationInput = {
  launchAgent?: string
  command?: string
  shellArgs?: readonly string[]
  isResumeOrRestore?: boolean
  isManagedWorkspace?: boolean
  /** Only trusted host runtime code may set this; never derived from caller env or argv. */
  trustedRecoveryShell?: boolean
  /** Only trusted host runtime or operator policy may set this. */
  trustedHeavyExecution?: boolean
  hasHeavyOutput?: boolean
}

const SAFE_RECOVERY_SHELL_FLAGS = new Set([
  '-l',
  '--login',
  '-i',
  '--interactive',
  '-noprofile',
  '--noprofile',
  '-norc',
  '--norc',
  '-noexit'
])

export function hasExecutionShellArgs(shellArgs: readonly string[] | undefined): boolean {
  if (!shellArgs || shellArgs.length === 0) {
    return false
  }
  return shellArgs.some((arg) => !SAFE_RECOVERY_SHELL_FLAGS.has(arg.trim().toLowerCase()))
}

/**
 * Classifies a launch strictly from trusted runtime facts.
 * Caller-supplied env variables or argv flags can never downgrade a launch into `control-recovery`.
 */
export function classifyStorageAdmissionLaunch(
  input: TrustedLaunchClassificationInput
): StorageAdmissionLaunchClass {
  const commandText =
    input.command ?? (input.shellArgs?.length ? input.shellArgs.join(' ') : undefined)
  const hasManagedAgent =
    Boolean(input.launchAgent?.trim()) || hasManagedAgentInCommand(commandText)
  const hasStartupCommand = Boolean(input.command?.trim()) || hasExecutionShellArgs(input.shellArgs)
  const hasHeavyOutput = input.hasHeavyOutput === true

  if (input.trustedHeavyExecution === true || hasHeavyOutput) {
    return 'heavy-execution'
  }
  if (
    input.trustedRecoveryShell === true &&
    !hasManagedAgent &&
    !hasStartupCommand &&
    !input.isResumeOrRestore &&
    !input.isManagedWorkspace
  ) {
    return 'control-recovery'
  }
  return 'managed-workspace'
}

export function isValidCanonicalAbsolutePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || hasControlChars(value)) {
    return false
  }
  return isAbsolute(value)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCompleteCanonicalRoots(
  partial: Partial<StorageAdmissionCanonicalRoots>
): partial is StorageAdmissionCanonicalRoots {
  return STORAGE_ADMISSION_OUTPUT_KINDS.every((key) => typeof partial[key] === 'string')
}

export function validateCanonicalRoots(candidate: unknown):
  | { ok: true; roots: StorageAdmissionCanonicalRoots }
  | {
      ok: false
      code: 'malformed_response' | 'missing_fields' | 'invalid_root_path'
      safeReason: string
    } {
  if (!isPlainRecord(candidate)) {
    return {
      ok: false,
      code: 'malformed_response',
      safeReason: 'Admission response roots must be a JSON object'
    }
  }
  const missing: string[] = []
  const partial: Partial<StorageAdmissionCanonicalRoots> = {}
  for (const key of STORAGE_ADMISSION_OUTPUT_KINDS) {
    if (!Object.hasOwn(candidate, key)) {
      missing.push(key)
      continue
    }
    const value = candidate[key]
    if (!isValidCanonicalAbsolutePath(value)) {
      return {
        ok: false,
        code: 'invalid_root_path',
        safeReason: `Admission root "${key}" is not a valid absolute path`
      }
    }
    partial[key] = value
  }
  if (missing.length > 0 || !isCompleteCanonicalRoots(partial)) {
    return {
      ok: false,
      code: 'missing_fields',
      safeReason: `Admission response missing required roots: ${missing.join(', ')}`
    }
  }
  return { ok: true, roots: partial }
}

export function buildCanonicalEnvPatch(
  roots: StorageAdmissionCanonicalRoots,
  mappings: StorageAdmissionEnvMappings = DEFAULT_STORAGE_ADMISSION_ENV_MAPPINGS
): Record<string, string> {
  const patch: Record<string, string> = {}
  for (const kind of STORAGE_ADMISSION_OUTPUT_KINDS) {
    const keys = mappings[kind] ?? DEFAULT_STORAGE_ADMISSION_ENV_MAPPINGS[kind]
    if (!keys) {
      continue
    }
    const value = roots[kind]
    for (const envKey of keys) {
      if (typeof envKey === 'string' && envKey.length > 0 && !envKey.includes('\0')) {
        patch[envKey] = value
      }
    }
  }
  return patch
}

export function collectExplicitEnvKeys(
  env: Record<string, string | undefined> | undefined,
  deletedKeys?: readonly string[]
): string[] {
  if (!env) {
    return []
  }
  const deleted = deletedKeys && deletedKeys.length > 0 ? new Set(deletedKeys) : null
  const keys: string[] = []
  for (const key of Object.keys(env)) {
    if (env[key] !== undefined && (deleted === null || !deleted.has(key))) {
      keys.push(key)
    }
  }
  return keys
}

export function collectKnownOutputDestinations(
  cwd: string,
  env?: Record<string, string | undefined>,
  explicitEnvKeys?: readonly string[]
): Partial<Record<StorageAdmissionOutputKind, string>> {
  const destinations: Partial<Record<StorageAdmissionOutputKind, string>> = {}
  if (isValidCanonicalAbsolutePath(cwd)) {
    destinations.workspace = cwd
  }
  if (!env) {
    return destinations
  }
  // When env-source tracking supplies explicit keys, omit inherited ambient defaults.
  const explicitSet =
    explicitEnvKeys === undefined
      ? null
      : new Set(
          process.platform === 'win32'
            ? explicitEnvKeys.map((key) => key.toUpperCase())
            : explicitEnvKeys
        )
  for (const kind of STORAGE_ADMISSION_OUTPUT_KINDS) {
    if (kind === 'workspace') {
      continue
    }
    const keys = DEFAULT_STORAGE_ADMISSION_ENV_MAPPINGS[kind]
    for (const key of keys) {
      if (explicitSet !== null) {
        const lookup = process.platform === 'win32' ? key.toUpperCase() : key
        if (!explicitSet.has(lookup)) {
          continue
        }
      }
      const value = env[key]
      if (isValidCanonicalAbsolutePath(value)) {
        destinations[kind] = value
        break
      }
    }
  }
  return destinations
}

export function computeOutputPlanDigest(plan: StorageAdmissionPlan): string {
  const orderedOutputs: Record<string, string> = {}
  for (const kind of STORAGE_ADMISSION_OUTPUT_KINDS) {
    const value = plan.outputDestinations[kind]
    if (value !== undefined) {
      orderedOutputs[kind] = value
    }
  }
  return createHash('sha256')
    .update(
      JSON.stringify({
        attemptId: plan.attemptId,
        targetHost: plan.targetHost,
        executionIdentity: plan.executionIdentity,
        launchClass: plan.launchClass,
        route: plan.route,
        agent: plan.agent,
        cwd: plan.cwd,
        outputDestinations: orderedOutputs
      })
    )
    .digest('hex')
}

export function applyStorageAdmissionToSpec<
  T extends { cwd: string; env: Record<string, string | undefined> }
>(spec: T, decision: StorageAdmissionAdmittedDecision): T {
  return {
    ...spec,
    cwd: decision.canonicalCwd,
    env: {
      ...spec.env,
      ...decision.envPatch
    }
  }
}

export function createDeniedDecision(
  plan: Pick<StorageAdmissionPlan, 'launchClass' | 'route' | 'agent'>,
  code: StorageAdmissionDenialCode,
  safeReason: string
): StorageAdmissionDeniedDecision {
  return {
    status: 'denied',
    code,
    safeReason: sanitizeReason(safeReason),
    terminal: true,
    launchClass: plan.launchClass,
    route: plan.route,
    agent: isValidAgentId(plan.agent) ? plan.agent : 'invalid'
  }
}

export function createStorageAdmissionLogEvent(
  plan: StorageAdmissionPlan,
  decision: StorageAdmissionAdmittedDecision | StorageAdmissionDeniedDecision
): StorageAdmissionLogEvent {
  if (decision.status === 'admitted') {
    return {
      event: 'storage-admission-decision',
      attemptId: plan.attemptId,
      agent: decision.agent,
      route: decision.route,
      launchClass: decision.launchClass,
      decision: 'admitted',
      canonicalRoots: { ...decision.canonicalRoots }
    }
  }
  return {
    event: 'storage-admission-decision',
    attemptId: plan.attemptId,
    agent: decision.agent,
    route: decision.route,
    launchClass: decision.launchClass,
    decision: 'denied',
    code: decision.code,
    safeReason: decision.safeReason
  }
}
