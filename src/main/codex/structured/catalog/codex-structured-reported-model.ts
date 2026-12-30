import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import type { StructuredAgentSessionOptionsReportedEvent } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { readRecord } from '../../app-server/codex-item-field-readers'

type ReportedModelSession = Pick<CodexSession, 'appliedSettings' | 'appliedTurnOptions'>

/** Codex's own model report after a send, never the pick the send carried. */
export function codexDispatchReportedModel(session: ReportedModelSession): () => string {
  const evidence = session.appliedSettings?.modelEvidence
  const switched = evidence?.beginSwitch()
  const appliedBefore = session.appliedTurnOptions?.model
  return () => {
    const applied = session.appliedTurnOptions?.model
    if (applied !== undefined && applied !== appliedBefore) {
      switched?.(applied)
    }
    return evidence?.value ?? ''
  }
}

/** Codex reports a model change in its thread settings, outside any send's reply. */
export function codexSettingsModelReport(
  session: Pick<
    CodexSession,
    'threadId' | 'fence' | 'acquisitionGeneration' | 'reportedOptions' | 'appliedSettings'
  >,
  event: { sessionId: string; threadId: string; method: string; params: unknown }
): StructuredAgentSessionOptionsReportedEvent | null {
  if (event.method !== 'thread/settings/updated' || event.threadId !== session.threadId) {
    return null
  }
  const { model } = readRecord(readRecord(event.params).threadSettings)
  if (typeof model !== 'string' || !model) {
    return null
  }
  return {
    type: 'options-reported',
    sessionId: event.sessionId,
    fence: session.fence,
    acquisitionGeneration: session.acquisitionGeneration,
    reportedOptions: {
      model: '',
      reportedPermissionMode: session.reportedOptions.reportedPermissionMode
    },
    // Noted at receipt; a send may have outdated this frame since.
    reportedModel: session.appliedSettings?.modelEvidence.value ?? model
  }
}
