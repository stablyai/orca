import type {
  VoiceTaskStatus,
  LiveVoiceTranscript
} from '../../../../../shared/agent-session/live-voice'
import type { FrameView } from '../../../../../shared/agent-session/live-voice-frame'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
export type NativeChatLiveVoiceIssue =
  | {
      kind:
        | 'model'
        | 'microphone-permission'
        | 'microphone'
        | 'playback'
        | 'connection'
        | 'unavailable'
    }
  | { kind: 'host'; message: string }

export type CallOptions = {
  target: RuntimeClientTarget
  sessionId: string
  onTask?: (status?: VoiceTaskStatus) => void
  onFrame?: (view: FrameView) => void
  /** The Codex chat the call runs on. */
  onChat: (sessionId: string | undefined) => void
  onLive: () => void
  onIssue: (issue: NativeChatLiveVoiceIssue) => void
  onTranscripts: (transcripts: LiveVoiceTranscript[]) => void
}

export type VoiceAnswer = { sdp: string; chatSessionId?: string }
