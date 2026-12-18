import type { ClaudeControlSurface } from '../sdk-transport/claude-agent-sdk-control-requests'

/** Present when the setting and CLI allow suggestions; `paused` is what this process was last told. */
export type ClaudePromptSuggestionPause = { ready: boolean; paused: boolean }

/** A new process generates until told otherwise. */
export function claudePromptSuggestionPause(): ClaudePromptSuggestionPause {
  return { ready: false, paused: false }
}

type ClaudePausableSession = {
  connection: Pick<ClaudeControlSurface, 'setPromptSuggestionsPaused'>
  promptSuggestionPause?: ClaudePromptSuggestionPause
}

/** Asks for suggestions only while a reader shows them; through 2.1.346 the CLI accepts a pause and still generates. */
export function syncClaudePromptSuggestionPause(
  session: ClaudePausableSession,
  wanted: boolean
): void {
  const state = session.promptSuggestionPause
  if (!state?.ready || state.paused === !wanted) {
    return
  }
  state.paused = !wanted
  void session.connection.setPromptSuggestionsPaused?.(!wanted).catch(() => {})
}

/** Once initialize has answered, so the CLI already runs with suggestions on. */
export function readyClaudePromptSuggestionPause(
  session: ClaudePausableSession,
  wanted: boolean
): void {
  if (session.promptSuggestionPause) {
    session.promptSuggestionPause.ready = true
    syncClaudePromptSuggestionPause(session, wanted)
  }
}
