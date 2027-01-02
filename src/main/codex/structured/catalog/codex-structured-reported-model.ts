import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import type { StructuredAgentSessionOptionsReportedEvent } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { readRecord } from '../../app-server/codex-item-field-readers'

type ReportingSession = Pick<
  CodexSession,
  'threadId' | 'fence' | 'acquisitionGeneration' | 'reportedOptions' | 'appliedSettings'
>

/** A frame can change the model report outside any send's reply: thread settings name a model, or
 *  a late echo admits a switch and so outdates `shown`, the report before the frame. */
export function codexFrameModelReport(
  session: ReportingSession,
  event: { sessionId: string; threadId: string; method: string; params: unknown },
  shown: string | undefined
): StructuredAgentSessionOptionsReportedEvent | null {
  if (session.appliedSettings?.modelEvidence.value !== shown) {
    return codexModelReport(session, event.sessionId)
  }
  if (event.method !== 'thread/settings/updated' || event.threadId !== session.threadId) {
    return null
  }
  const { model } = readRecord(readRecord(event.params).threadSettings)
  if (typeof model !== 'string' || !model) {
    return null
  }
  // Noted at receipt; a send may have outdated this frame since.
  return codexModelReport(session, event.sessionId, model)
}

export function codexModelReport(
  session: ReportingSession,
  sessionId: string,
  fallback = ''
): StructuredAgentSessionOptionsReportedEvent {
  return {
    type: 'options-reported',
    sessionId,
    fence: session.fence,
    acquisitionGeneration: session.acquisitionGeneration,
    reportedOptions: {
      model: '',
      reportedPermissionMode: session.reportedOptions.reportedPermissionMode
    },
    reportedModel: session.appliedSettings?.modelEvidence.value ?? fallback
  }
}
