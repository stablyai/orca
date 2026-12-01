import { CODEX_REALTIME_VOICE_INSTRUCTIONS } from './codex-realtime-voice-instructions'

export function codexRealtimeStartParams(input: {
  threadId: string
  offerSdp: string
  voice: string | undefined
  initialItems: readonly unknown[]
}): Record<string, unknown> {
  return {
    threadId: input.threadId,
    outputModality: 'audio',
    transport: { type: 'webrtc', sdp: input.offerSdp },
    version: 'v3',
    // Codex forwards the thread's own replies; Orca never appends text or speech itself.
    clientManagedHandoffs: false,
    // The default startup context reads other threads and the workspace tree.
    includeStartupContext: false,
    // A flush would start a turn after the user hung up.
    flushTranscriptTailOnSessionEnd: false,
    backendReasoningStatus: false,
    realtimeStartInstructions: CODEX_REALTIME_VOICE_INSTRUCTIONS,
    // Codex rejects a voice its v3 list lacks; without one it uses its configured default.
    ...(input.voice ? { voice: input.voice } : {}),
    ...(input.initialItems.length > 0 ? { initialItems: input.initialItems } : {})
  }
}
