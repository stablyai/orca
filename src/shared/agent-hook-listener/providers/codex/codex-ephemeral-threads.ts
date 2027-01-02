import type { AgentHookEventPayload } from '../../listener-event'
import type { HookListenerState } from '../../listener-state'
import { readString } from '../../tool-input-preview'

// Enough for any run of /side chats in one pane; the oldest ended long ago.
const MAX_FORKS_PER_PANE = 16
// Codex's hidden temporary threads (tui/src/temporary_structured_request.rs) run hooks when managed config pins them on.
const CODEX_HIDDEN_THREAD_PROMPT_PREFIXES = [
  // tui/src/app/thread_title.rs
  'Generate a concise, single-line task title',
  // context-fragments/src/recap_prompt.rs
  'Write a brief catch-up for a user returning to this task.'
]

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
  // Codex's hidden threads start like a new conversation; only their prompt tells them apart.
  if (source === 'startup') {
    state.codexHeldEphemeralStartByPaneKey.set(paneKey, sessionId)
    return undefined
  }
  const held = state.codexHeldEphemeralStartByPaneKey.get(paneKey) === sessionId
  if (held && eventName !== 'UserPromptSubmit') {
    return undefined
  }
  if (held) {
    state.codexHeldEphemeralStartByPaneKey.delete(paneKey)
  }
  // Checked without a held start too: a restart, or another thread's start, can lose it.
  if (eventName === 'UserPromptSubmit' && isHiddenThreadPrompt(readString(hookPayload, 'prompt'))) {
    return recordFork()
  }
  if (held) {
    // Replay the held start so every receiver lets the new conversation take the pane.
    return 'SessionStart'
  }
  if (source === 'clear') {
    return eventName
  }
  const row = state.lastStatusByPaneKey.get(paneKey)
  return rowHoldsOtherCodexThread(row, sessionId, eventName === 'Stop') ? undefined : eventName
}

function isHiddenThreadPrompt(prompt: string | undefined): boolean {
  const legacyRecap =
    prompt?.startsWith(
      'Write a brief catch-up for a user returning to this Codex task. In at most 40 words'
    ) && prompt.includes('\n\nRecent conversation:\n')
  return Boolean(
    legacyRecap || CODEX_HIDDEN_THREAD_PROMPT_PREFIXES.some((prefix) => prompt?.startsWith(prefix))
  )
}

export function readUnboundCodexStop(
  source: AgentHookEventPayload['source'],
  eventName: unknown,
  hookPayload: Record<string, unknown>,
  previous: AgentHookEventPayload | undefined
): true | undefined {
  return source === 'codex' &&
    eventName === 'Stop' &&
    hookPayload.transcript_path === null &&
    !readString(hookPayload, 'agent_id') &&
    (!previous?.providerSession || previous.unboundCodexStop)
    ? true
    : undefined
}

export function rowHoldsOtherCodexThread(
  row:
    | Pick<AgentHookEventPayload, 'payload' | 'providerSession' | 'source' | 'hookEventName'>
    | undefined,
  sessionId: string,
  ephemeralStop = false
): boolean {
  const thread = row?.payload.agentType === 'codex' ? row.providerSession : undefined
  // A launch can copy a prompt, and a side tool can arrive without one after a restart.
  const resume = ephemeralStop && !row?.source && !row?.hookEventName
  return Boolean(thread && thread.id !== sessionId && (thread.transcriptPath || resume))
}
