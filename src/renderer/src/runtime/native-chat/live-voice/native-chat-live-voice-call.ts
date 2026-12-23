import { voiceFrames, type PhotoStatus } from '../../../../../shared/agent-session/live-voice-frame'
import {
  LIVE_VOICE_RECOVERY_MS,
  hasLiveVoiceModelMismatch,
  type LiveVoiceTranscript,
  type VoiceTaskStatus
} from '../../../../../shared/agent-session/live-voice'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { stopVoiceOnHost } from './native-chat-live-voice-stop'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'

import type {
  NativeChatLiveVoiceIssue,
  CallOptions,
  VoiceAnswer
} from './native-chat-live-voice-types'
export type { NativeChatLiveVoiceIssue } from './native-chat-live-voice-types'

// The first call also creates and starts the Codex chat.
const CONNECT_TIMEOUT_MS = 50_000
const POLL_INTERVAL_MS = 500

export function createNativeChatLiveVoiceCall({
  target,
  sessionId,
  onTask,
  onFrame,
  onChat,
  onLive,
  onIssue,
  onTranscripts
}: CallOptions) {
  const params = { sessionId, callId: createNonSecureContextUuid() }
  const peer = new RTCPeerConnection()
  const { sender } = peer.addTransceiver('audio', { direction: 'sendrecv' })
  const channel = peer.createDataChannel('oai-events')
  const audio = new Audio()
  const startAdmission = new AbortController()
  audio.muted = true

  let live = false
  let closed = false
  let activating = false
  let startSent = false
  let microphone: MediaStream | null = null
  let remoteAudio: MediaStream | null = null
  let connectTimer: number | undefined
  let pollTimer: number | undefined
  let recoveryTimer: number | undefined
  let lastPollAt = 0

  const frames = voiceFrames(
    (request) =>
      callRuntimeRpc<{ photo?: PhotoStatus }>(
        target,
        'agentSession.voiceConversation',
        { ...params, ...request },
        { background: true, wake: false, timeoutMs: 7000, admissionSignal: startAdmission.signal }
      ),
    (view) => onFrame?.(view)
  )
  const stop = (reason = 'user-ended'): void => {
    if (closed) {
      return
    }
    closed = true
    frames.close()
    startAdmission.abort()
    window.clearTimeout(connectTimer)
    window.clearTimeout(pollTimer)
    window.clearTimeout(recoveryTimer)
    audio.muted = true
    audio.pause()
    audio.srcObject = null
    microphone?.getTracks().forEach((track) => track.stop())
    microphone = null
    remoteAudio?.getTracks().forEach((track) => track.stop())
    remoteAudio = null
    channel.close()
    peer.close()
    if (startSent) {
      stopVoiceOnHost(target, params, reason)
    }
  }

  const fail = (issue: NativeChatLiveVoiceIssue, reason: string = issue.kind): void => {
    if (!closed) {
      stop(reason)
      onIssue(issue)
    }
  }

  const poll = async (): Promise<void> => {
    pollTimer = undefined
    const wasLive = live
    try {
      const { transcripts, photo, task } = await callRuntimeRpc<{
        task?: VoiceTaskStatus
        transcripts: LiveVoiceTranscript[]
        photo?: PhotoStatus
      }>(
        target,
        'agentSession.voiceConversation',
        { ...params, action: 'poll' },
        { background: true, wake: false, timeoutMs: 5_000 }
      )
      lastPollAt = performance.now()
      if (!closed) {
        if (live) {
          onTask?.(task)
          frames.observe(photo)
          onTranscripts(transcripts)
        }
        pollTimer = window.setTimeout(() => void poll(), live && !wasLive ? 0 : POLL_INTERVAL_MS)
      }
    } catch (error) {
      const refused = error instanceof RuntimeRpcCallError && error.code === 'runtime_error'
      if (!live || refused || performance.now() - lastPollAt > LIVE_VOICE_RECOVERY_MS) {
        fail({ kind: 'connection' }, refused ? 'host-ended-call' : 'computer-unreachable')
      } else if (!closed) {
        pollTimer = window.setTimeout(() => void poll(), POLL_INTERVAL_MS)
      }
    }
  }

  const activateMedia = async (): Promise<void> => {
    if (closed || activating || peer.connectionState !== 'connected' || !remoteAudio) {
      return
    }
    activating = true
    let captured: MediaStream
    try {
      captured = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true }
      })
    } catch {
      fail({ kind: 'microphone' })
      return
    }
    if (closed) {
      captured.getTracks().forEach((track) => track.stop())
      return
    }
    microphone = captured
    const track = captured.getAudioTracks()[0]
    if (!track || track.readyState !== 'live') {
      fail({ kind: 'microphone' })
      return
    }
    track.enabled = false
    const interrupted = (): void => fail({ kind: 'microphone' })
    track.addEventListener('ended', interrupted, { once: true })
    track.addEventListener('mute', interrupted, { once: true })
    if (track.muted) {
      interrupted()
      return
    }
    try {
      await sender.replaceTrack(track)
    } catch {
      fail({ kind: 'connection' }, 'microphone-attach-failed')
      return
    }
    if (!closed) {
      audio.srcObject = remoteAudio
      audio.muted = false
      void audio.play().catch(() => fail({ kind: 'playback' }))
      track.enabled = true
      window.clearTimeout(connectTimer)
      live = true
      if (pollTimer !== undefined) {
        window.clearTimeout(pollTimer)
        void poll()
      }
      onLive()
    }
  }

  channel.addEventListener('message', ({ data }) => {
    if (closed || typeof data !== 'string') {
      return
    }
    if (hasLiveVoiceModelMismatch(data)) {
      fail({ kind: 'model' })
    }
  })

  channel.addEventListener('close', () => fail({ kind: 'connection' }, 'voice-service-hung-up'))
  channel.addEventListener('error', () => fail({ kind: 'connection' }, 'data-channel-error'))
  peer.addEventListener('connectionstatechange', () => {
    window.clearTimeout(recoveryTimer)
    if (peer.connectionState === 'connected') {
      void activateMedia()
    } else if (peer.connectionState === 'disconnected') {
      // WebRTC often recovers from a short network drop by itself.
      recoveryTimer = window.setTimeout(
        () => fail({ kind: 'connection' }, 'network-lost-15s'),
        LIVE_VOICE_RECOVERY_MS
      )
    } else if (peer.connectionState === 'failed' || peer.connectionState === 'closed') {
      fail({ kind: 'connection' }, `network-${peer.connectionState}`)
    }
  })
  peer.addEventListener('track', ({ track }) => {
    if (!closed && track.kind === 'audio') {
      remoteAudio = new MediaStream([track])
      track.addEventListener('ended', () => fail({ kind: 'connection' }, 'audio-track-ended'), {
        once: true
      })
      void activateMedia()
    }
  })

  const connect = async (): Promise<void> => {
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) {
          fail({ kind: 'connection' }, 'window-hidden')
        }
      },
      { signal: startAdmission.signal }
    )
    if (document.hidden || closed) {
      fail({ kind: 'connection' }, 'window-hidden')
      return
    }
    const permission = await window.api.developerPermissions
      .request({ id: 'microphone' })
      .catch(() => null)
    if (closed || permission?.status !== 'granted') {
      fail({ kind: 'microphone-permission' })
      return
    }
    connectTimer = window.setTimeout(
      () => fail({ kind: 'connection' }, 'connect-timed-out'),
      CONNECT_TIMEOUT_MS
    )
    try {
      const offer = await peer.createOffer()
      await peer.setLocalDescription(offer)
      const sdp = peer.localDescription?.sdp
      if (closed) {
        return
      }
      if (!sdp) {
        fail({ kind: 'connection' }, 'no-call-offer')
        return
      }
      let answer: VoiceAnswer
      try {
        answer = await callRuntimeRpc<VoiceAnswer>(
          target,
          'agentSession.voiceConversation',
          { ...params, action: 'start', sdp },
          {
            timeoutMs: CONNECT_TIMEOUT_MS,
            wake: true,
            admissionSignal: startAdmission.signal,
            beforeSend: () => {
              startSent = true
            }
          }
        )
      } finally {
        if (closed && startSent) {
          stopVoiceOnHost(target, params, 'ended-while-starting')
        }
      }
      if (!closed) {
        onChat(answer.chatSessionId)
        void poll()
        await peer.setRemoteDescription({ type: 'answer', sdp: answer.sdp })
      }
    } catch (error) {
      if (!(error instanceof RuntimeRpcCallError)) {
        fail({ kind: 'connection' }, 'start-failed')
      } else if (error.code === 'method_not_found' || error.code === 'forbidden') {
        fail({ kind: 'unavailable' })
      } else {
        fail({ kind: 'host', message: error.message })
      }
    }
  }

  return {
    connect,
    stop,
    shareFrame: (jpeg: string) => (live && !closed ? frames.share(jpeg) : undefined),
    cancelTask: (id: string) => {
      if (!closed && live) {
        void callRuntimeRpc(
          target,
          'agentSession.voiceConversation',
          { ...params, action: 'cancelTask', id },
          { background: true, wake: false, timeoutMs: 4000 }
        ).catch(() => {})
      }
    },
    cancelFrame: frames.cancel
  }
}
