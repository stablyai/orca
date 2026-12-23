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
}

let session: VoiceSession | undefined
let call: ReturnType<typeof createNativeChatLiveVoiceCall> | null = null
const listeners = new Set<() => void>()
const panels = new Set<string>()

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

export const activeVoiceCall = () => call

export function startVoiceSession(target: RuntimeClientTarget, sessionId: string): void {
  if (call) {
    stopVoiceSession()
  }
  session = { target, sessionId, state: { phase: 'connecting' }, transcripts: [] }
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

/** A call lives while a panel for one of its chats is on screen; moving between them keeps it. */
export function holdVoicePanel(target: RuntimeClientTarget, sessionId: string): () => void {
  const key = chatKey(target, sessionId)
  panels.add(key)
  return () => {
    panels.delete(key)
    window.setTimeout(() => {
      if (call && ![...panels].some((id) => isCallChat(id))) {
        stopVoiceSession('left-chat')
      }
    }, 5000)
  }
}

function isCallChat(key: string): boolean {
  return (
    session !== undefined &&
    [session.sessionId, session.chatSessionId].some(
      (id) => id !== undefined && chatKey(session!.target, id) === key
    )
  )
}

window.addEventListener('pagehide', () => stopVoiceSession('window-closed'))
