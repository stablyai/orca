import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import type { StructuredAgentSessionOptionsReportedEvent } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { readRecord } from '../../app-server/codex-item-field-readers'

type ReportedModelSession = Pick<CodexSession, 'appliedSettings' | 'appliedTurnOptions'>

/** Codex's own model report after a send, never the pick the send carried. */
export function codexDispatchReportedModel(session: ReportedModelSession): () => string {
  const reportedBefore = session.appliedSettings?.model
  const appliedBefore = session.appliedTurnOptions?.model
  return () => {
    const reported = session.appliedSettings?.model
    const applied = session.appliedTurnOptions?.model
    // The send switched models and Codex has not reported since, so its last report is stale.
    const stale =
      applied !== undefined &&
      applied !== appliedBefore &&
      applied !== reported &&
      reported === reportedBefore
    return stale ? 'default' : (reported ?? '')
  }
}

/** Codex reports a model change in its thread settings, outside any send's reply. */
export function codexSettingsModelReport(
  session: Pick<CodexSession, 'threadId' | 'fence' | 'acquisitionGeneration' | 'reportedOptions'>,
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
    reportedModel: model
  }
}
