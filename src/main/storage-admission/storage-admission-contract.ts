export const STORAGE_ADMISSION_AGENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/
export const STORAGE_ADMISSION_DENIED_PREFIX = 'storage_admission_denied:'
export const STORAGE_ADMISSION_SPAWN_ERROR_CODE = 'STORAGE_ADMISSION_DENIED'
export const DEFAULT_STORAGE_ADMISSION_DEADLINE_MS = 2_000
export const MAX_STORAGE_ADMISSION_DEADLINE_MS = 10_000

export const STORAGE_ADMISSION_OUTPUT_KINDS = [
  'workspace',
  'build',
  'cache',
  'scratch',
  'render',
  'vm'
] as const

export type StorageAdmissionOutputKind = (typeof STORAGE_ADMISSION_OUTPUT_KINDS)[number]

export type StorageAdmissionCanonicalRoots = Record<StorageAdmissionOutputKind, string>

export type StorageAdmissionLaunchClass =
  | 'control-recovery'
  | 'managed-workspace'
  | 'heavy-execution'

export type StorageAdmissionRoute =
  | 'pty-preflight'
  | 'pty-native'
  | 'pty-ipc'
  | 'pty-runtime'
  | 'provider-direct'
  | 'provider-worker'
  | 'provider-hosted'
  | 'provider-relay'

export type StorageAdmissionDenialCode =
  | 'policy_invalid'
  | 'identity_mismatch'
  | 'attempt_mismatch'
  | 'agent_id_invalid'
  | 'deadline_exceeded'
  | 'canceled'
  | 'usage_error'
  | 'refused'
  | 'helper_failed'
  | 'helper_signal'
  | 'malformed_response'
  | 'missing_fields'
  | 'invalid_root_path'
  | 'adapter_error'

export type StorageAdmissionExecutionIdentity = {
  uid: number | null
  gid: number | null
  hostId: string
  processPid: number
}

export type StorageAdmissionPlan = {
  attemptId: string
  targetHost: string
  executionIdentity: StorageAdmissionExecutionIdentity
  launchClass: StorageAdmissionLaunchClass
  route: StorageAdmissionRoute
  agent: string
  cwd: string
  outputDestinations: Partial<Record<StorageAdmissionOutputKind, string>>
}

export type StorageAdmissionEnvMappings = Partial<
  Record<StorageAdmissionOutputKind, readonly string[]>
>

export const DEFAULT_STORAGE_ADMISSION_ENV_MAPPINGS: Readonly<
  Record<StorageAdmissionOutputKind, readonly string[]>
> = {
  workspace: [],
  build: ['CARGO_TARGET_DIR', 'CARGO_BUILD_BUILD_DIR'],
  cache: ['XDG_CACHE_HOME'],
  scratch: ['TMPDIR', 'TMP', 'TEMP'],
  render: [],
  vm: []
}

export type StorageAdmissionDisabledDecision = {
  status: 'disabled'
}

export type StorageAdmissionAdmittedDecision = {
  status: 'admitted'
  attemptId: string
  executionIdentity: StorageAdmissionExecutionIdentity
  launchClass: StorageAdmissionLaunchClass
  route: StorageAdmissionRoute
  agent: string
  outputPlanDigest: string
  canonicalCwd: string
  canonicalRoots: StorageAdmissionCanonicalRoots
  envPatch: Record<string, string>
  decidedAtMs: number
  monotonicExpiresAtMs: number
}

export type StorageAdmissionDeniedDecision = {
  status: 'denied'
  code: StorageAdmissionDenialCode
  safeReason: string
  terminal: true
  launchClass: StorageAdmissionLaunchClass
  route: StorageAdmissionRoute
  agent: string
}

export type StorageAdmissionDecision =
  | StorageAdmissionDisabledDecision
  | StorageAdmissionAdmittedDecision
  | StorageAdmissionDeniedDecision

export type StorageAdmissionAdapterResult =
  | {
      status: 'admitted'
      canonicalRoots: unknown
      canonicalCwd?: unknown
      agent?: unknown
      executionIdentity?: Partial<StorageAdmissionExecutionIdentity>
    }
  | {
      status: 'denied'
      code: StorageAdmissionDenialCode
      safeReason: string
      terminal: true
    }

export type StorageAdmissionAdapter = {
  evaluate(
    plan: StorageAdmissionPlan,
    signal: AbortSignal,
    deadlineMs: number
  ): Promise<StorageAdmissionAdapterResult>
}

export type StorageAdmissionLogEvent = {
  event: 'storage-admission-decision'
  attemptId: string
  agent: string
  route: StorageAdmissionRoute
  launchClass: StorageAdmissionLaunchClass
  decision: 'admitted' | 'denied'
  code?: StorageAdmissionDenialCode
  safeReason?: string
  canonicalRoots?: StorageAdmissionCanonicalRoots
}

export type StorageAdmissionLogger = (entry: StorageAdmissionLogEvent) => void

const SAFE_DENIAL_LOG_REASONS: Readonly<Record<StorageAdmissionDenialCode, string>> = {
  policy_invalid: 'policy_invalid',
  identity_mismatch: 'identity_mismatch',
  attempt_mismatch: 'attempt_mismatch',
  agent_id_invalid: 'agent_id_invalid',
  deadline_exceeded: 'deadline_exceeded',
  canceled: 'canceled',
  usage_error: 'helper_usage_error_exit_64',
  refused: 'helper_refused_exit_75',
  helper_failed: 'helper_exited_nonzero',
  helper_signal: 'helper_terminated_by_signal',
  malformed_response: 'helper_malformed_response',
  missing_fields: 'helper_missing_fields',
  invalid_root_path: 'invalid_root_path',
  adapter_error: 'adapter_error'
}

export const defaultStorageAdmissionLogger: StorageAdmissionLogger = (entry) => {
  const safeEntry: StorageAdmissionLogEvent =
    entry.decision === 'denied' && entry.code
      ? { ...entry, safeReason: SAFE_DENIAL_LOG_REASONS[entry.code] }
      : entry
  console.info('[storage-admission]', JSON.stringify(safeEntry))
}

export function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) {
      return true
    }
  }
  return false
}

export function sanitizeReason(reason: string): string {
  let out = ''
  let prevSpace = false
  for (let i = 0; i < reason.length; i += 1) {
    const code = reason.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) {
      if (!prevSpace) {
        out += ' '
        prevSpace = true
      }
      continue
    }
    out += reason[i]
    prevSpace = false
  }
  return out.trim().slice(0, 240)
}

export class StorageAdmissionError extends Error {
  readonly code: StorageAdmissionDenialCode
  readonly safeReason: string
  readonly terminal = true as const
  readonly decision: StorageAdmissionDeniedDecision

  constructor(decision: StorageAdmissionDeniedDecision) {
    const safeReason = sanitizeReason(decision.safeReason)
    super(`${STORAGE_ADMISSION_DENIED_PREFIX}${decision.code}:${safeReason}`)
    this.name = 'StorageAdmissionError'
    this.code = decision.code
    this.safeReason = safeReason
    this.decision = { ...decision, safeReason, terminal: true }
  }
}

export function isStorageAdmissionDenialMessage(message: string): boolean {
  return message.includes(STORAGE_ADMISSION_DENIED_PREFIX)
}

export function isStorageAdmissionDenialError(error: unknown): boolean {
  if (error instanceof StorageAdmissionError) {
    return true
  }
  if (typeof error === 'object' && error !== null) {
    if (
      'code' in error &&
      error.code === STORAGE_ADMISSION_SPAWN_ERROR_CODE &&
      'terminal' in error &&
      error.terminal === true
    ) {
      return true
    }
    if (
      'message' in error &&
      typeof error.message === 'string' &&
      isStorageAdmissionDenialMessage(error.message)
    ) {
      return true
    }
  }
  return typeof error === 'string' && isStorageAdmissionDenialMessage(error)
}

export function currentExecutionIdentity(hostId = 'local'): StorageAdmissionExecutionIdentity {
  return {
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
    gid: typeof process.getgid === 'function' ? process.getgid() : null,
    hostId,
    processPid: process.pid
  }
}

export function sameExecutionIdentity(
  left: StorageAdmissionExecutionIdentity,
  right: StorageAdmissionExecutionIdentity
): boolean {
  return (
    left.uid === right.uid &&
    left.gid === right.gid &&
    left.hostId === right.hostId &&
    left.processPid === right.processPid
  )
}

export function isValidAgentId(agent: unknown): agent is string {
  return typeof agent === 'string' && STORAGE_ADMISSION_AGENT_ID_PATTERN.test(agent)
}

/**
 * Preserves any explicit non-empty agent identifier verbatim so invalid IDs fail strict
 * validation (`agent_id_invalid`) instead of being silently rewritten to a fallback role.
 */
export function resolvePlanAgentId(raw: string | undefined | null, fallback = 'shell'): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed.length > 0) {
      return trimmed
    }
  }
  return fallback
}

export function normalizeSafeAgentId(raw: string | undefined | null, fallback = 'shell'): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (STORAGE_ADMISSION_AGENT_ID_PATTERN.test(trimmed)) {
      return trimmed
    }
  }
  return fallback
}
