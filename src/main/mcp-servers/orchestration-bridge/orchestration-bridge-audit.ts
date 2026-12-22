// What the bridge did, without what was said: hashes and sizes only, one JSON line per event.
import { chmodSync, closeSync, constants, mkdirSync, openSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
import type { ApprovalOutcome } from './orchestration-bridge-approval'

export type OrchestrationBridgeAuditEvent = {
  eventId: string
  sessionId: string
  workspacePath: string
  operation: 'list' | 'send' | 'reply'
  requestId?: string
  resolvedTo?: string
  messageType?: string
  messageId?: string
  subjectSha256?: string
  bodySha256?: string
  bodyBytes?: number
  policyRuleId?: string
  approvalOutcome?: ApprovalOutcome
  approvalDurationMs?: number
  /** `authorized` is written before the effect, so no send goes out that the log can't hold. */
  outcome:
    | 'authorized'
    | 'completed'
    /** The receipt of an earlier call answered this one; nothing was sent now. */
    | 'replayed'
    /** The bot already had this same request, so no second message was stored. */
    | 'duplicate'
    /** It failed after the yes, so the message may or may not have gone out. */
    | 'unknown'
    | 'refused'
  errorCode?: string
}

export type OrchestrationBridgeAudit = (event: OrchestrationBridgeAuditEvent) => void

export function orchestrationBridgeAuditLog(file: string): OrchestrationBridgeAudit {
  return (event) => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const fd = openSync(
      file,
      constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
      0o600
    )
    try {
      writeSync(fd, `${JSON.stringify({ timestamp: new Date().toISOString(), ...event })}\n`)
    } finally {
      closeSync(fd)
    }
    chmodSync(file, 0o600)
  }
}
