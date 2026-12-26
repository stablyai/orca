import { asPlainRecord } from '#shared/validation/plain-record'

// Accept nested and envelope fields for compatibility across Codex versions.

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function readCodexThreadId(payload: unknown): string | null {
  const root = asPlainRecord(payload)
  if (!root) {
    return null
  }
  return nonEmptyString(asPlainRecord(root.thread)?.id) ?? nonEmptyString(root.threadId)
}

export function readCodexTurnId(payload: unknown): string | null {
  const root = asPlainRecord(payload)
  if (!root) {
    return null
  }
  return nonEmptyString(asPlainRecord(root.turn)?.id) ?? nonEmptyString(root.turnId)
}

export function readCodexTurnStatus(payload: unknown): string | null {
  const root = asPlainRecord(payload)
  if (!root) {
    return null
  }
  return nonEmptyString(asPlainRecord(root.turn)?.status) ?? nonEmptyString(root.status)
}

export function readCodexTurnErrorMessage(payload: unknown): string | null {
  return nonEmptyString(asPlainRecord(asPlainRecord(asPlainRecord(payload)?.turn)?.error)?.message)
}

export function readCodexTurnDurationMs(payload: unknown): number | null {
  const root = asPlainRecord(payload)
  if (!root) {
    return null
  }
  const value = asPlainRecord(root.turn)?.durationMs ?? root.durationMs
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function readCodexErrorWillRetry(payload: unknown): boolean {
  return asPlainRecord(payload)?.willRetry === true
}

export function readCodexErrorMessage(payload: unknown): string | null {
  return nonEmptyString(asPlainRecord(asPlainRecord(payload)?.error)?.message)
}

export function readCodexErrorAdditionalDetails(payload: unknown): string | null {
  return nonEmptyString(asPlainRecord(asPlainRecord(payload)?.error)?.additionalDetails)
}

/** Codex versions encode error variants as either strings or single-key objects. */
export function readCodexErrorInfo(payload: unknown): { error: string; status?: unknown } | null {
  const info = asPlainRecord(asPlainRecord(payload)?.error)?.codexErrorInfo
  const bare = nonEmptyString(info)
  if (bare) {
    return { error: bare }
  }
  const [variant, fields] = Object.entries(asPlainRecord(info) ?? {})[0] ?? []
  return variant ? { error: variant, status: asPlainRecord(fields)?.httpStatusCode } : null
}

/** notLoaded does not prove a thread stopped running. */
export function codexThreadStoppedRunning(payload: unknown): boolean {
  const type = asPlainRecord(asPlainRecord(payload)?.status)?.type
  return type === 'idle' || type === 'systemError'
}

/** Only an explicit active status establishes execution ownership. */
export function codexThreadIsActive(payload: unknown): boolean {
  return asPlainRecord(asPlainRecord(payload)?.status)?.type === 'active'
}

export function codexThreadWaitsOnUser(payload: unknown): boolean {
  const status = asPlainRecord(asPlainRecord(payload)?.status)
  const flags = status?.type === 'active' ? status.activeFlags : null
  return (
    Array.isArray(flags) &&
    flags.some((flag) => flag === 'waitingOnApproval' || flag === 'waitingOnUserInput')
  )
}
