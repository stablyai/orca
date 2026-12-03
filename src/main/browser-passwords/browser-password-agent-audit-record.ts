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
import type { BrowserPasswordAgentDecision } from './browser-password-agent-approval'

/** What a login call learned along the way, filled in as it goes. */
export type BrowserPasswordAgentAuditTrail = {
  entryId: string | null
  pageOrigin: string | null
  browserProfileId: string | null
  approval: BrowserPasswordAgentAuditApproval
}

export function newBrowserPasswordAgentAuditTrail(): BrowserPasswordAgentAuditTrail {
  return { entryId: null, pageOrigin: null, browserProfileId: null, approval: 'none' }
}

/** The e2e stand-in answers in the dialog's place, so its record says `dialog`. */
export function auditApprovalOf(
  decision: BrowserPasswordAgentDecision
): BrowserPasswordAgentAuditApproval {
  if (!decision.allowed) {
    return 'denied'
  }
  return decision.via === 'touch-id' ? 'touch-id' : 'dialog'
}

export function browserPasswordAgentAuditRecord(
  trail: BrowserPasswordAgentAuditTrail,
  caller: BrowserPasswordAgentAuditCaller,
  result: BrowserPasswordAgentLoginResult | null,
  at: number
): BrowserPasswordAgentAuditRecord {
  return {
    at,
    entryId: result?.entryId ?? trail.entryId,
    pageOrigin: trail.pageOrigin,
    browserProfileId: trail.browserProfileId,
    caller: { kind: caller.kind, id: caller.id, verified: caller.verified },
    action: 'login',
    approval: trail.approval,
    result: result?.status ?? 'error'
  }
}

const CALLER_KINDS = ['bot', 'paired-device', 'agent-session', 'local-cli', 'desktop'] as const
export const AGENT_AUDIT_APPROVALS = ['touch-id', 'dialog', 'allow-rule', 'denied', 'none'] as const
const RESULTS = [...BROWSER_PASSWORD_AGENT_LOGIN_STATUSES, 'error'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function oneOf<T extends string>(options: readonly T[], value: unknown): T | null {
  return options.find((option) => option === value) ?? null
}

function nullableString(value: unknown): string | null | undefined {
  return value === null || typeof value === 'string' ? value : undefined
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
  if (
    typeof value.at !== 'number' ||
    value.action !== 'login' ||
    !caller ||
    !approval ||
    !result ||
    entryId === undefined ||
    pageOrigin === undefined ||
    browserProfileId === undefined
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
    result
  }
}
