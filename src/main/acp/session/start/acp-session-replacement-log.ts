import {
  acpBackendLaunchForResume,
  acpBeforeResumeReplacementReason
} from '../../launch/acp-conversation-backend-contract'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import { acpReplacement } from './acp-session-reopen-failure'

type ReplacementLogger = {
  warn(message: string, details?: Record<string, unknown>): void
}

/** Checks for a pre-reopen replacement, logs a non-secret diagnostic code, and returns the takeover link. */
export function acpBeforeResumeReplacement(
  logger: ReplacementLogger | undefined,
  launch: AcpStructuredLaunch,
  resume: NonNullable<AcpStructuredLaunch['resume']>,
  sessionId: string,
  replacedAt: number
) {
  const backend = launch.spec.conversationBackend
  const reason = acpBeforeResumeReplacementReason(backend, launch, resume)
  if (!reason) {
    return null
  }
  const detail = backend?.replacementDetailBeforeResume?.(
    resume.cursor,
    acpBackendLaunchForResume(launch, resume)
  )
  logger?.warn('Replacing saved ACP session before reopen', {
    scope: 'acp-session-replaced',
    agent: launch.spec.agent,
    sessionId,
    previousSessionId: resume.sessionId,
    reason,
    ...(detail ? { detail } : {})
  })
  return acpReplacement(resume.key, reason, replacedAt)
}
