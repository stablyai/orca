import type { StructuredAgentSessionAdapter as SessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { CodexRealtimeVoice } from '../realtime/codex-realtime-voice'
import { codexRewindsForgettingVoice } from './codex-structured-rewind-voice'
import type {
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from './codex-structured-session-state'

/** The adapter's voice state with the rewind, voice start and idle members that depend on it. */
export function codexVoiceMembers(
  sessions: Map<string, CodexSession>,
  requestTimeoutMs: () => number | undefined
) {
  const voice = new CodexRealtimeVoice()
  const rewinds = codexRewindsForgettingVoice(sessions, voice, requestTimeoutMs)
  return {
    voice,
    rewinds,
    /** Deps whose child-ended events also end that child's voice session. */
    adopt: (deps: CodexStructuredSessionAdapterDeps) =>
      voice.endWithChildren(deps, (id) => sessions.get(id)?.connection),
    startVoiceConversation: rewinds.startVoice,
    listVoiceConversationVoices: (sessionId: string) => voice.listVoices(sessions.get(sessionId)),
    confirmIdle: (sessionId: string): ReturnType<NonNullable<SessionAdapter['confirmIdle']>> =>
      voice.confirmIdle(sessionId)
  }
}
