import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { CodexRealtimeVoice } from '../realtime/codex-realtime-voice'
import { prepareCodexRewind, rewindCodexSession } from '../threads/codex-structured-rewind'
import {
  requireLiveCodexSession,
  type CodexSession,
  type CodexStructuredSessionAdapterDeps
} from './codex-structured-session-state'
import { recoverCodexRewindAtStart } from './codex-structured-start-verdict'

type Rewinds = Required<
  Pick<StructuredAgentSessionAdapter, 'prepareRewind' | 'rewind' | 'recoverRewind'>
>

/** Calls, and rewinds, which end a call that heard what they undo. */
export function codexVoiceMembers(
  sessions: Map<string, CodexSession>,
  deps: () => Pick<CodexStructuredSessionAdapterDeps, 'requestTimeoutMs'>
): {
  calls: CodexRealtimeVoice
  prepare: Rewinds['prepareRewind']
  rewind: Rewinds['rewind']
  recover: Rewinds['recoverRewind']
} {
  const calls = new CodexRealtimeVoice(sessions)
  return {
    calls,
    prepare: (input) =>
      prepareCodexRewind(
        requireLiveCodexSession(sessions, input.sessionId),
        input,
        deps().requestTimeoutMs
      ),
    rewind: (input) => {
      calls.endForRewind(input.sessionId)
      return rewindCodexSession(
        requireLiveCodexSession(sessions, input.sessionId),
        input,
        deps().requestTimeoutMs
      )
    },
    recover: (input) => recoverCodexRewindAtStart(sessions, input, deps().requestTimeoutMs)
  }
}
