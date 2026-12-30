import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import type { StructuredAgentSessionOptionsReportedEvent } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { readRecord } from '../../app-server/codex-item-field-readers'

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
