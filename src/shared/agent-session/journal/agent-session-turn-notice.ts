/** A host notice about the turn that the fold never hides. */
export const AGENT_SESSION_TURN_NOTICE_PRESENTATION = 'turn-notice'

export const AGENT_SESSION_THOUGHT_ONLY_NOTICE = {
  kind: 'status',
  tone: 'warning',
  presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
  text: 'The agent finished thinking without sending a reply. Ask it to send the final reply.'
} as const
