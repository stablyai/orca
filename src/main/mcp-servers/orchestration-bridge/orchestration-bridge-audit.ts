// What the bridge did, without what was said: hashes and sizes only, one JSON line per event.
import { constants } from 'node:fs'
import { mkdir, open } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ApprovalOutcome } from './orchestration-bridge-approval'
import type { OrchestrationBridgeGrant } from './orchestration-bridge-grants'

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

export const who = (
  grant: OrchestrationBridgeGrant
): Pick<OrchestrationBridgeAuditEvent, 'sessionId' | 'workspacePath'> => ({
  sessionId: grant.sessionId,
  workspacePath: grant.workspacePath
})

export type OrchestrationBridgeAudit = (event: OrchestrationBridgeAuditEvent) => Promise<void>

export function orchestrationBridgeAuditLog(file: string): OrchestrationBridgeAudit {
  return async (event) => {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    const log = await open(
      file,
      constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
      0o600
    )
    try {
      await log.appendFile(`${JSON.stringify({ timestamp: new Date().toISOString(), ...event })}\n`)
      await log.chmod(0o600)
    } finally {
      await log.close()
    }
  }
}
