import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'

/** Pi posted only because its input box changed, which says nothing of its turn. */
export function reportsOnlyComposerDraft(event: AgentHookEventPayload): boolean {
  return event.hookEventName === 'composer_draft' && event.isReplay !== true
}

/** The row with the input box reading Pi took as it sent the event, and nothing else of the event. */
export function withReportedComposerDraft<Row extends AgentHookEventPayload>(
  previous: Row,
  event: AgentHookEventPayload
): Row {
  const { agentType, composerDraft } = event.payload
  return composerDraft === undefined ||
    event.isReplay === true ||
    agentType !== previous.payload.agentType ||
    composerDraft === previous.payload.composerDraft
    ? previous
    : { ...previous, payload: { ...previous.payload, composerDraft } }
}
