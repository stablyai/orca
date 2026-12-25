import { isRecord } from '../../../validation/record'
import type { AgentSessionRecord } from '../agent-session-record'

export type UsageLimitContinueIdentity = { turnItemId: string; resetsAt: number }
/** A turn that ended early because Orca warned it of a usage limit, and when that limit resets. */
export type AgentSessionUsageLimitPause = { turnId: string; resetsAt: number }

const isOptionalTurnReset = (value: unknown, turnKey: 'turnItemId' | 'turnId'): boolean =>
  value === undefined ||
  (isRecord(value) &&
    typeof value[turnKey] === 'string' &&
    value[turnKey].length > 0 &&
    typeof value.resetsAt === 'number' &&
    Number.isFinite(value.resetsAt))

export const hasValidOptionalUsageLimitFields = (record: Record<string, unknown>): boolean =>
  isOptionalTurnReset(record.usageLimitContinueCancel, 'turnItemId') &&
  isOptionalTurnReset(record.usageLimitPause, 'turnId')

export function cancelAgentSessionUsageLimitContinue(
  record: AgentSessionRecord,
  cut: UsageLimitContinueIdentity
): AgentSessionRecord {
  return record.usageLimitContinueCancel?.turnItemId === cut.turnItemId &&
    record.usageLimitContinueCancel.resetsAt === cut.resetsAt
    ? record
    : { ...record, usageLimitContinueCancel: cut, updatedAt: Date.now() }
}

export function clearAgentSessionUsageLimitContinue(
  record: AgentSessionRecord,
  cut: UsageLimitContinueIdentity
): AgentSessionRecord {
  if (record.usageLimitContinueCancel?.turnItemId !== cut.turnItemId) {
    return record
  }
  const { usageLimitContinueCancel: _cleared, ...rest } = record
  return { ...rest, updatedAt: Date.now() }
}
