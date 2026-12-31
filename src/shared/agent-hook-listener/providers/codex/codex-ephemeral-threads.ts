import type { AgentHookEventPayload } from '../../listener-event'
import type { HookListenerState } from '../../listener-state'
import { readString } from '../../tool-input-preview'

// Enough for any run of /side chats in one pane; the oldest ended long ago.
const MAX_FORKS_PER_PANE = 16
// Codex's hidden temporary threads (tui/src/temporary_structured_request.rs) run hooks when managed config pins them on.
const RECAP_PREFIX = 'Write a brief catch-up for a user returning to this task.'

function isHiddenThreadPrompt(prompt: string, heldOverRollout: boolean): boolean {
  // Without a held start over a known rollout, require the structured recap and its history.
  if (!heldOverRollout) {
    return (
      prompt.startsWith(`${RECAP_PREFIX} Return JSON with summary and nullable next_action.`) &&
      prompt.includes('\n\nConversation:\n')
    )
  }
  return (
    prompt.startsWith('Generate a concise, single-line task title') ||
    prompt.startsWith(RECAP_PREFIX) ||
    (prompt.startsWith(
      'Write a brief catch-up for a user returning to this Codex task. In at most 40 words'
    ) &&
      prompt.includes('\n\nRecent conversation:\n'))
  )
}

// A /side thread shares the pane/process but cannot change its status; identify it from SessionStart or the persisted pane thread.
// Persisted identity survives restart and does not depend on parsed rollout availability.
// Returns the event to apply: undefined drops a foreign thread's hook.
export function codexHookEventForEphemeralThread(
  state: HookListenerState,
  paneKey: string,
  eventName: unknown,
  hookPayload: Record<string, unknown>
): unknown {
  const sessionId = readString(hookPayload, 'session_id')
  if (!sessionId || readString(hookPayload, 'agent_id') || hookPayload.transcript_path !== null) {
    return eventName
  }
  const forks = state.codexEphemeralForkSessionsByPaneKey.get(paneKey) ?? []
  if (forks.includes(sessionId)) {
    return undefined
  }
  const recordFork = (): undefined => {
    state.codexEphemeralForkSessionsByPaneKey.set(
      paneKey,
      [...forks, sessionId].slice(-MAX_FORKS_PER_PANE)
    )
    return undefined
  }
  const source = eventName === 'SessionStart' ? readString(hookPayload, 'source') : undefined
  if (source === 'fork') {
    return recordFork()
  }
  const row = state.lastStatusByPaneKey.get(paneKey)
  // A recap can be the first hook after resume, before the pane has a rollout or even a row.
  const newSession = row?.providerSession?.id !== sessionId
  if (source === 'startup' && newSession) {
    state.codexHeldEphemeralStartByPaneKey.set(paneKey, sessionId)
    return undefined
  }
  const held = state.codexHeldEphemeralStartByPaneKey.get(paneKey) === sessionId
  if (held && eventName !== 'UserPromptSubmit') {
    return undefined
  }
  if (eventName === 'UserPromptSubmit' && (held || newSession)) {
    if (held) {
      state.codexHeldEphemeralStartByPaneKey.delete(paneKey)
    }
    const prompt = readString(hookPayload, 'prompt') ?? ''
    if (isHiddenThreadPrompt(prompt, held && rowHoldsOtherCodexThread(row, sessionId))) {
      return recordFork()
    }
    // Replay the held start so every receiver lets the new conversation take the pane.
    if (held) {
      return 'SessionStart'
    }
  }
  if (source === 'startup' || source === 'clear') {
    return eventName
  }
  return rowHoldsOtherCodexThread(row, sessionId) ? undefined : eventName
}

/** Whether the pane's stored Codex row is a different thread, one with a rollout. */
export function rowHoldsOtherCodexThread(
  row: Pick<AgentHookEventPayload, 'payload' | 'providerSession'> | undefined,
  sessionId: string
): boolean {
  const thread = row?.payload.agentType === 'codex' ? row.providerSession : undefined
  return Boolean(thread?.transcriptPath && thread.id !== sessionId)
}
