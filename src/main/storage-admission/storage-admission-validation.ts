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

function mergedMappingKeysForKind(
  kind: StorageAdmissionOutputKind,
  mappings?: StorageAdmissionEnvMappings
): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  const push = (key: string): void => {
    if (typeof key === 'string' && key.length > 0 && !key.includes('\0') && !seen.has(key)) {
      seen.add(key)
      result.push(key)
    }
  }
  for (const key of DEFAULT_STORAGE_ADMISSION_ENV_MAPPINGS[kind]) {
    push(key)
  }
  const custom = mappings?.[kind]
  if (custom) {
    for (const key of custom) {
      push(key)
    }
  }
  return result
}

export function buildCanonicalEnvPatch(
  roots: StorageAdmissionCanonicalRoots,
  mappings: StorageAdmissionEnvMappings = DEFAULT_STORAGE_ADMISSION_ENV_MAPPINGS
): Record<string, string> {
  const patch: Record<string, string> = {}
  for (const kind of STORAGE_ADMISSION_OUTPUT_KINDS) {
    const value = roots[kind]
    // Always include default output keys so omitted inherited defaults cannot survive custom/empty mappings.
    for (const envKey of mergedMappingKeysForKind(kind, mappings)) {
      patch[envKey] = value
    }
  }
  return patch
}

export function mergeCanonicalEnvPatch(
  baseEnv: Record<string, string | undefined>,
  patch: Record<string, string>,
  platform: NodeJS.Platform = process.platform
): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = { ...baseEnv }
  if (platform === 'win32') {
    const upperPatchKeys = new Set(Object.keys(patch).map((key) => key.toUpperCase()))
    for (const existingKey of Object.keys(merged)) {
      if (upperPatchKeys.has(existingKey.toUpperCase()) && !Object.hasOwn(patch, existingKey)) {
        delete merged[existingKey]
      }
    }
  }
  return Object.assign(merged, patch)
}

export function collectExplicitEnvKeys(
  env: Record<string, string | undefined> | undefined,
  deletedKeys?: readonly string[],
  platform: NodeJS.Platform = process.platform
): string[] {
  if (!env) {
    return []
  }
  const normalize = (key: string): string => (platform === 'win32' ? key.toUpperCase() : key)
  const deleted = deletedKeys && deletedKeys.length > 0 ? new Set(deletedKeys.map(normalize)) : null
  const keys: string[] = []
  for (const key of Object.keys(env)) {
    if (env[key] !== undefined && (deleted === null || !deleted.has(normalize(key)))) {
      keys.push(key)
    }
  }
  return keys
}

export type CollectOutputDestinationsOptions = {
  envMappings?: StorageAdmissionEnvMappings
  platform?: NodeJS.Platform
}

function isAbsoluteForPlatform(value: unknown, platform: NodeJS.Platform): value is string {
  if (typeof value !== 'string' || value.length === 0 || hasControlChars(value)) {
    return false
  }
  return platform === 'win32'
    ? /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\') || isAbsolute(value)
    : isAbsolute(value)
}

export function collectKnownOutputDestinations(
  cwd: string,
  env?: Record<string, string | undefined>,
  explicitEnvKeys?: readonly string[],
  options?: CollectOutputDestinationsOptions
): Partial<Record<StorageAdmissionOutputKind, string>> {
  const platform = options?.platform ?? process.platform
  const destinations: Partial<Record<StorageAdmissionOutputKind, string>> = {}
  if (isAbsoluteForPlatform(cwd, platform)) {
    destinations.workspace = cwd
  }
  if (!env) {
    return destinations
  }
  // When env-source tracking supplies explicit keys, omit inherited ambient defaults.
  const normalize = (key: string): string => (platform === 'win32' ? key.toUpperCase() : key)
  const explicitSet = explicitEnvKeys === undefined ? null : new Set(explicitEnvKeys.map(normalize))
  const envEntries = platform === 'win32' ? Object.entries(env) : null
  for (const kind of STORAGE_ADMISSION_OUTPUT_KINDS) {
    if (kind === 'workspace') {
      continue
    }
    const keys = mergedMappingKeysForKind(kind, options?.envMappings)
    if (platform === 'win32' && envEntries) {
      let matchedValue: string | undefined
      const upperMappingKeys = new Set(keys.map((key) => key.toUpperCase()))
      for (const [entryKey, value] of envEntries) {
        const upperEntry = entryKey.toUpperCase()
        if (!upperMappingKeys.has(upperEntry)) {
          continue
        }
        if (explicitSet !== null && !explicitSet.has(upperEntry)) {
          continue
        }
        if (isAbsoluteForPlatform(value, platform)) {
          matchedValue = value
        }
      }
      if (matchedValue !== undefined) {
        destinations[kind] = matchedValue
      }
      continue
    }
    for (const key of keys) {
      if (explicitSet !== null && !explicitSet.has(key)) {
        continue
      }
      const value = env[key]
      if (isAbsoluteForPlatform(value, platform)) {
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
>(
  spec: T,
  decision: StorageAdmissionAdmittedDecision,
  platform: NodeJS.Platform = process.platform
): T {
  return {
    ...spec,
    cwd: decision.canonicalCwd,
    env: mergeCanonicalEnvPatch(spec.env, decision.envPatch, platform)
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
