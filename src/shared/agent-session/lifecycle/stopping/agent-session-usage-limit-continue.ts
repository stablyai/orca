import type { AgentSessionRecord } from '../agent-session-record'

export type UsageLimitContinueIdentity = { turnItemId: string; resetsAt: number }

export type UsageLimitResumeCut = UsageLimitContinueIdentity & { resetFromSwitch?: true }

/** A switch supplies a temporary reset for a journal cut whose own reset is unknown. */
export function cancelsCut(
  cancel: UsageLimitContinueIdentity | undefined,
  cut: { turnItemId: string; resetsAt?: number; resetFromSwitch?: true }
): boolean {
  return (
    cancel?.turnItemId === cut.turnItemId &&
    (cut.resetFromSwitch === true || cut.resetsAt === undefined || cancel.resetsAt === cut.resetsAt)
  )
}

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

export function cancelAgentSessionUsageLimitContinue(
  record: AgentSessionRecord,
  cut: UsageLimitContinueIdentity
): AgentSessionRecord {
  return cancelsCut(record.usageLimitContinueCancel, cut)
    ? record
    : { ...record, usageLimitContinueCancel: cut, updatedAt: Date.now() }
}

/** Withdraws the person's cancel of this same cut, so the host schedules it again; a cancel of
 *  another cut is left alone, since it never held this one back. */
export function resumeAgentSessionUsageLimitContinue(
  record: AgentSessionRecord,
  cut: UsageLimitResumeCut
): AgentSessionRecord {
  if (!cancelsCut(record.usageLimitContinueCancel, cut)) {
    return record
  }
  const next = { ...record, updatedAt: Date.now() }
  delete next.usageLimitContinueCancel
  return next
}
