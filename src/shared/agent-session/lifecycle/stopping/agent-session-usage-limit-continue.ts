import type { AgentSessionRecord } from '../agent-session-record'

export type UsageLimitContinueIdentity = { turnItemId: string; resetsAt: number }

export function isOptionalUsageLimitContinueCancel(
  value: unknown
): value is UsageLimitContinueIdentity | undefined {
  return (
    value === undefined ||
    (typeof value === 'object' &&
      value !== null &&
      'turnItemId' in value &&
      typeof value.turnItemId === 'string' &&
      value.turnItemId.length > 0 &&
      'resetsAt' in value &&
      typeof value.resetsAt === 'number' &&
      Number.isFinite(value.resetsAt))
  )
}

/** Whether the person's cancel names exactly this cut, so the host leaves it to them. */
export function cancelsUsageLimitContinue(
  record: AgentSessionRecord,
  cut: UsageLimitContinueIdentity
): boolean {
  return (
    record.usageLimitContinueCancel?.turnItemId === cut.turnItemId &&
    record.usageLimitContinueCancel.resetsAt === cut.resetsAt
  )
}

export function cancelAgentSessionUsageLimitContinue(
  record: AgentSessionRecord,
  cut: UsageLimitContinueIdentity
): AgentSessionRecord {
  return cancelsUsageLimitContinue(record, cut)
    ? record
    : { ...record, usageLimitContinueCancel: cut, updatedAt: Date.now() }
}

/** Withdraws the person's cancel of this same cut, so the host schedules it again; a cancel of
 *  another cut is left alone, since it never held this one back. */
export function resumeAgentSessionUsageLimitContinue(
  record: AgentSessionRecord,
  cut: UsageLimitContinueIdentity
): AgentSessionRecord {
  if (!cancelsUsageLimitContinue(record, cut)) {
    return record
  }
  const next = { ...record, updatedAt: Date.now() }
  delete next.usageLimitContinueCancel
  return next
}
