/** What a live call reports to its client; `ended` is last. */
export type AgentVoiceEvent =
  | { type: 'answer'; sdp: string }
  | { type: 'heard'; role: 'user' | 'assistant'; text: string; final: boolean }
  | { type: 'ended'; reason: string }

export type AgentVoiceStart = {
  sessionId: string
  /** The client's WebRTC offer; the client owns the microphone and speaker. */
  sdp: string
  model: string
  /** For the chat's agent, which does the work, not for the voice that talks. */
  instructions: string
  emit: (event: AgentVoiceEvent) => void
}

export type StructuredAgentSessionVoiceAdapter = {
  /** Voice on the live child's own conversation; absent when the agent has none. */
  startVoice?(input: AgentVoiceStart): { stop: () => void }
}
