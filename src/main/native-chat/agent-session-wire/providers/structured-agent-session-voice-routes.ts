import type { StructuredAgentSessionVoiceAdapter as Voice } from './structured-agent-session-voice-adapter'

type Owner = (sessionId: string) => Voice | null | undefined

/** Only a live child can carry a voice session; a resting chat refuses rather than starting one. */
export const liveVoiceStart =
  (owner: Owner): NonNullable<Voice['startVoiceConversation']> =>
  (input) => {
    const live = owner(input.sessionId)
    if (!live?.startVoiceConversation) {
      input.emit({ type: 'refused', reason: live ? 'unsupported' : 'not-running' })
      return { stop: () => {} }
    }
    return live.startVoiceConversation(input)
  }

export const liveVoiceVoices =
  (owner: Owner): NonNullable<Voice['listVoiceConversationVoices']> =>
  async (sessionId) =>
    (await owner(sessionId)?.listVoiceConversationVoices?.(sessionId)) ?? null
