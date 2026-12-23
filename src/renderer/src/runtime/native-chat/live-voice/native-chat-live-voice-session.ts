import type { FrameView } from '../../../../../shared/agent-session/live-voice-frame'
import type {
  LiveVoiceTranscript,
  VoiceTaskStatus
} from '../../../../../shared/agent-session/live-voice'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  createNativeChatLiveVoiceCall,
  type NativeChatLiveVoiceIssue
} from './native-chat-live-voice-call'

export type VoiceCallState =
  | { phase: 'idle' | 'connecting' | 'live' | 'ended' }
  | { phase: 'failed'; issue: NativeChatLiveVoiceIssue }

export type VoiceSession = {
  target: RuntimeClientTarget
  /** The chat voice was started from. */
  sessionId: string
  /** The Codex chat doing the work; the same one when started there. */
  chatSessionId?: string
  state: VoiceCallState
  transcripts: LiveVoiceTranscript[]
  task?: VoiceTaskStatus
  frame?: FrameView
  /** The call's own panel, kept through a switch between its two chats. */
  panelOpen: boolean
}

let session: VoiceSession | undefined
let call: ReturnType<typeof createNativeChatLiveVoiceCall> | null = null
const listeners = new Set<() => void>()

const chatKey = (target: RuntimeClientTarget, sessionId: string) =>
  JSON.stringify([target, sessionId])

function update(fields: Partial<VoiceSession>): void {
  if (session) {
    session = { ...session, ...fields }
    listeners.forEach((listener) => listener())
  }
}

export function subscribeVoiceSession(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The call, for either of its two chats. */
export function voiceSessionOf(
  target: RuntimeClientTarget,
  sessionId: string
): VoiceSession | undefined {
  const key = chatKey(target, sessionId)
  return session &&
    [session.sessionId, session.chatSessionId].some(
      (id) => id !== undefined && chatKey(session!.target, id) === key
    )
    ? session
    : undefined
}

/** The call that is starting or running, whichever chat is on screen. */
export function liveVoiceSession(): VoiceSession | undefined {
  return call ? session : undefined
}

export function setVoicePanelOpen(panelOpen: boolean): void {
  update({ panelOpen })
}

export const activeVoiceCall = () => call

export function startVoiceSession(target: RuntimeClientTarget, sessionId: string): void {
  if (call) {
    stopVoiceSession()
  }
  session = { target, sessionId, state: { phase: 'connecting' }, transcripts: [], panelOpen: true }
  try {
    call = createNativeChatLiveVoiceCall({
      target,
      sessionId,
      onTask: (task) => update({ task }),
      onFrame: (frame) => update({ frame }),
      onChat: (chatSessionId) => update({ chatSessionId }),
      onLive: () => update({ state: { phase: 'live' } }),
      onIssue: (issue) => {
        call = null
        update({ frame: undefined, state: { phase: 'failed', issue } })
      },
      onTranscripts: (transcripts) => update({ transcripts })
    })
    update({})
    void call.connect()
  } catch {
    call = null
    update({ state: { phase: 'failed', issue: { kind: 'connection' } } })
  }
}

export function stopVoiceSession(reason?: string): void {
  if (call) {
    call.stop(reason)
    call = null
    update({ frame: undefined, state: { phase: 'ended' } })
  }
}

window.addEventListener('pagehide', () => stopVoiceSession('window-closed'))
