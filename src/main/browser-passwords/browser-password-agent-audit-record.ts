/**
 * Building and reading agent login records. A record is made from ids, origins and statuses only,
 * field by field, so nothing else that happened to be at hand (a username, a value) can slip in.
 */
import type {
  BrowserPasswordAgentAuditApproval,
  BrowserPasswordAgentAuditCaller,
  BrowserPasswordAgentAuditRecord
} from '../../shared/browser/passwords/browser-password-agent-access'
import {
  BROWSER_PASSWORD_AGENT_LOGIN_STATUSES,
  type BrowserPasswordAgentLoginResult
} from '../../shared/browser/passwords/browser-password-agent-login'
import { SEALED_AUDIT_STARTED, SEALED_AUDIT_USE_ID_MAX } from '../agent-secrets/sealed-audit-log'
import type { BrowserPasswordAgentDecision } from './browser-password-agent-approval'

/** What a login call learned along the way, filled in as it goes. */
export type BrowserPasswordAgentAuditTrail = {
  entryId: string | null
  pageOrigin: string | null
  browserProfileId: string | null
  approval: BrowserPasswordAgentAuditApproval
  /** Set once the call is approved and its `started` line is due. */
  useId: string | null
}

export function newBrowserPasswordAgentAuditTrail(): BrowserPasswordAgentAuditTrail {
  return { entryId: null, pageOrigin: null, browserProfileId: null, approval: 'none', useId: null }
}

/**
 * What the record says of a person's answer: `denied` only when they declined. When Orca could not
 * ask (Touch ID locked out, the dialog failed to open, no way to ask known), nobody answered, so it
 * is `none`. The e2e stand-in answers in the dialog's place, so its record says `dialog`.
 */
export function auditApprovalOf(
  decision: BrowserPasswordAgentDecision
): BrowserPasswordAgentAuditApproval {
  if (!decision.allowed) {
    return decision.reason === 'declined' ? 'denied' : 'none'
  }
  return decision.via === 'touch-id' ? 'touch-id' : 'dialog'
}

function recordOf(
  trail: BrowserPasswordAgentAuditTrail,
  caller: BrowserPasswordAgentAuditCaller,
  entryId: string | null,
  result: BrowserPasswordAgentAuditRecord['result'],
  at: number
): BrowserPasswordAgentAuditRecord {
  return {
    at,
    entryId,
    pageOrigin: trail.pageOrigin,
    browserProfileId: trail.browserProfileId,
    caller: { kind: caller.kind, id: caller.id, verified: caller.verified },
    action: 'login',
    approval: trail.approval,
    ...(trail.useId !== null ? { useId: trail.useId } : {}),
    result
  }
}

/** The call's line once it ends, whatever its result. */
export function browserPasswordAgentAuditRecord(
  trail: BrowserPasswordAgentAuditTrail,
  caller: BrowserPasswordAgentAuditCaller,
  result: BrowserPasswordAgentLoginResult | null,
  at: number
): BrowserPasswordAgentAuditRecord {
  return recordOf(trail, caller, result?.entryId ?? trail.entryId, result?.status ?? 'error', at)
}

/** The line written before the password goes to the page; the trail must have its `useId`. */
export function browserPasswordAgentAuditAttempt(
  trail: BrowserPasswordAgentAuditTrail,
  caller: BrowserPasswordAgentAuditCaller,
  at: number
): BrowserPasswordAgentAuditRecord {
  return recordOf(trail, caller, trail.entryId, SEALED_AUDIT_STARTED, at)
}

const CALLER_KINDS = ['bot', 'paired-device', 'agent-session', 'local-cli', 'desktop'] as const
export const AGENT_AUDIT_APPROVALS = ['touch-id', 'dialog', 'allow-rule', 'denied', 'none'] as const
const RESULTS = [...BROWSER_PASSWORD_AGENT_LOGIN_STATUSES, 'error', SEALED_AUDIT_STARTED] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function oneOf<T extends string>(options: readonly T[], value: unknown): T | null {
  return options.find((option) => option === value) ?? null
}

function nullableString(value: unknown): string | null | undefined {
  return value === null || typeof value === 'string' ? value : undefined
}

/** A use id field from an unsealed line: absent, an id, or null when it is not one. */
export function readAgentAuditUseId(value: unknown): string | undefined | null {
  if (value === undefined) {
    return undefined
  }
  return typeof value === 'string' && value.length > 0 && value.length <= SEALED_AUDIT_USE_ID_MAX
    ? value
    : null
}

/** A caller field from an unsealed line; shared with the API key record. */
export function readAgentAuditCaller(value: unknown): BrowserPasswordAgentAuditCaller | null {
  const kind = isRecord(value) ? oneOf(CALLER_KINDS, value.kind) : null
  const id = isRecord(value) ? nullableString(value.id) : undefined
  if (!isRecord(value) || !kind || id === undefined || typeof value.verified !== 'boolean') {
    return null
  }
  return { kind, id, verified: value.verified }
}

/** A record from one unsealed line, or null when the line is not one. */
export function readBrowserPasswordAgentAuditRecord(
  json: string
): BrowserPasswordAgentAuditRecord | null {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  if (!isRecord(value)) {
    return null
  }
  const caller = readAgentAuditCaller(value.caller)
  const approval = oneOf(AGENT_AUDIT_APPROVALS, value.approval)
  const result = oneOf(RESULTS, value.result)
  const entryId = nullableString(value.entryId)
  const pageOrigin = nullableString(value.pageOrigin)
  const browserProfileId = nullableString(value.browserProfileId)
  const useId = readAgentAuditUseId(value.useId)
  if (
    typeof value.at !== 'number' ||
    value.action !== 'login' ||
    !caller ||
    !approval ||
    !result ||
    entryId === undefined ||
    pageOrigin === undefined ||
    browserProfileId === undefined ||
    useId === null
  ) {
    return null
  }
  return {
    at: value.at,
    entryId,
    pageOrigin,
    browserProfileId,
    caller,
    action: 'login',
    approval,
    ...(useId !== undefined ? { useId } : {}),
    result
  }
}
