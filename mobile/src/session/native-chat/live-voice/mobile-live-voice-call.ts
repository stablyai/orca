import {
  voiceFrames,
  type FrameView
} from '../../../../../src/shared/agent-session/live-voice-frame'
import { hasLiveAudio } from '../../../mobile-web-shell/bridge/native-capabilities/bridge-live-voice-verb'
import {
  LIVE_VOICE_RECOVERY_MS,
  type LiveVoiceTranscript,
  type VoiceTaskStatus
} from '../../../../../src/shared/agent-session/live-voice'
import type { LiveVoiceState } from '../../../mobile-web-shell/bridge/native-capabilities/bridge-live-voice-verb'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { RpcRefusedError } from '../../../transport/rpc/rpc-refused-error'
import { mobileLiveVoiceRpc } from './mobile-live-voice-rpc'
import type { MobileLiveVoiceBridge } from './use-mobile-live-voice-bridge'

export type MobileLiveVoiceSnapshot = {
  /** The Codex chat doing the work, once the call is answered. */
  chatSessionId?: string
  task?: VoiceTaskStatus
  state: LiveVoiceState
  transcripts: readonly LiveVoiceTranscript[]
  frame?: FrameView
  speaker: boolean
  preview?: { open: boolean; error?: 'denied' | 'error' }
}

export type MobileVoicePreviewView = {
  labels: { snap: string; flip: string; close: string; move: string }
  describe: (frame: FrameView) => string
  keepClear: () => number
}

export function createMobileLiveVoiceCall({
  client,
  sessionId,
  callId,
  bridge,
  onSnapshot
}: {
  client: RpcClient
  sessionId: string
  callId: string
  bridge: MobileLiveVoiceBridge
  onSnapshot: (snapshot: MobileLiveVoiceSnapshot) => void
}) {
  const rpc = mobileLiveVoiceRpc(client, sessionId, callId)
  const generation = client.getGeneration?.()
  let snapshot: MobileLiveVoiceSnapshot = { state: 'pending', transcripts: [], speaker: false }
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let negotiation: Promise<void> | undefined
  let hasAnswer = false
  let nextHostPollAt = 0
  let lastHostPollAt = 0
  let stopWatching = () => {}
  let settingSpeaker = false
  let previewProbed = false
  let previewView: MobileVoicePreviewView | undefined
  let previewTimer: ReturnType<typeof setTimeout> | undefined
  // Snap numbers only grow within a call, so a redelivered or reopened snap is sent once.
  let takenSnap = 0

  function publish(update: Partial<MobileLiveVoiceSnapshot>) {
    snapshot = { ...snapshot, ...update }
    onSnapshot(snapshot)
  }

  const frames = voiceFrames(rpc.frame, (frame) => publish({ frame }))
  function close(state: LiveVoiceState, reason: string, notify = true) {
    if (closed) {
      return
    }
    closed = true
    frames.close()
    clearTimeout(timer)
    previewView = undefined
    clearTimeout(previewTimer)
    stopWatching()
    void bridge({ action: 'stop', callId }).catch(() => undefined)
    if (negotiation) {
      const stopHost = () => rpc.stop().catch(() => undefined)
      void rpc.stop(reason).catch(() => undefined)
      // A canceled start can reach the host after the first stop.
      void negotiation.finally(stopHost)
    }
    if (notify) {
      publish({ state, speaker: false, frame: undefined, preview: undefined })
    }
  }

  function endPreview(error?: 'denied' | 'error') {
    previewView = undefined
    clearTimeout(previewTimer)
    publish({ preview: { open: false, error } })
  }

  /** What the phone itself saw; an older app shell cannot say. */
  async function explain() {
    try {
      return (await bridge({ action: 'explain', callId })).detail
    } catch {
      return undefined
    }
  }

  async function probePreview() {
    previewProbed = true
    try {
      const { preview } = await bridge({ action: 'previewProbe', callId })
      if (!closed && preview) {
        publish({ preview: { open: false } })
      }
    } catch {
      // An older app shell has no floating preview; the reviewed still remains.
    }
  }

  function takeSnap(snap?: { seq: number; jpeg: string }) {
    if (snap && snap.seq > takenSnap) {
      takenSnap = snap.seq
      void frames.share(snap.jpeg)
    }
  }

  async function syncPreview(view: MobileVoicePreviewView) {
    const frame = snapshot.frame
    try {
      const { preview } = await bridge({
        action: 'previewSync',
        callId,
        status: frame ? view.describe(frame) : '',
        canSnap: !!frame && frame.phase !== 'sending',
        ack: takenSnap,
        keepClear: Math.max(0, Math.round(view.keepClear()))
      })
      if (closed || previewView !== view) {
        return
      }
      takeSnap(preview?.snap)
      if (!preview?.open) {
        endPreview(preview?.error)
        return
      }
      previewTimer = setTimeout(() => void syncPreview(view), 250)
    } catch {
      if (!closed && previewView === view) {
        closePreview()
      }
    }
  }

  function closePreview() {
    if (previewView) {
      endPreview()
      void bridge({ action: 'previewClose', callId }).then(
        ({ preview }) => takeSnap(preview?.snap),
        () => undefined
      )
    }
  }

  async function negotiate(sdp: string) {
    try {
      const answer = await rpc.start(sdp)
      if (!closed) {
        hasAnswer = true
        publish({ chatSessionId: answer.chatSessionId })
        await bridge({ action: 'answer', callId, sdp: answer.sdp })
      }
    } catch (error) {
      const unsupported = error instanceof RpcRefusedError && error.code === 'method_not_found'
      close(unsupported ? 'unsupported' : 'connect', 'start-refused')
    }
  }

  // Audio does not run through the paired computer, so a short drop there need not end the call.
  async function pollHost(live: boolean) {
    try {
      const polled = await rpc.poll()
      lastHostPollAt = performance.now()
      return polled
    } catch (error) {
      const recoverable = live && lastHostPollAt > 0 && !(error instanceof RpcRefusedError)
      if (!recoverable || performance.now() - lastHostPollAt > LIVE_VOICE_RECOVERY_MS) {
        throw error
      }
      return undefined
    }
  }

  async function read(action: 'prepare' | 'read') {
    try {
      const { state, sdp, camera } = await bridge({ action, callId })
      if (closed) {
        return
      }
      if (state !== 'pending' && !hasLiveAudio(state)) {
        close(state, (await explain()) ?? state)
        return
      }
      if (sdp && !negotiation) {
        negotiation = negotiate(sdp)
      }
      if (hasLiveAudio(state) && snapshot.state !== state) {
        nextHostPollAt = 0
        publish({ state })
      }
      if (camera && hasLiveAudio(state) && !previewProbed) {
        await probePreview()
        if (closed) {
          return
        }
      }
      const now = performance.now()
      if (hasAnswer && now >= nextHostPollAt) {
        nextHostPollAt = now + 500
        const polled = await pollHost(hasLiveAudio(state))
        if (polled && !closed && hasLiveAudio(state)) {
          if (camera) {
            frames.observe(polled.photo)
          }
          publish({ transcripts: polled.transcripts, task: polled.task })
        }
      }
      if (!closed) {
        timer = setTimeout(() => void read('read'), hasLiveAudio(state) ? 500 : 400)
      }
    } catch (error) {
      const refused = error instanceof RpcRefusedError
      close(
        hasLiveAudio(snapshot.state) ? 'disconnected' : 'connect',
        refused ? 'host-ended-call' : 'computer-unreachable'
      )
    }
  }

  return {
    start() {
      if (client.getState() !== 'connected') {
        close('disconnected', 'computer-not-connected')
        return
      }
      stopWatching = client.onStateChange((state) => {
        const changed = state !== 'connected' || generation !== client.getGeneration?.()
        if (changed && !lastHostPollAt) {
          close('disconnected', 'computer-link-dropped-before-live')
        }
      })
      publish({ state: 'pending' })
      void read('prepare')
    },
    stop: () => close('idle', 'user-ended'),
    dispose: () => close('idle', 'left-chat', false),
    async captureFrame() {
      if (closed || !hasLiveAudio(snapshot.state) || !snapshot.frame) {
        return 'cancel'
      }
      const { capture } = await bridge({ action: 'captureFrame', callId })
      return closed ? 'cancel' : (capture ?? 'error')
    },
    cameraSettings: () => bridge({ action: 'cameraSettings', callId }),
    async openPreview(view: MobileVoicePreviewView) {
      if (closed || previewView || !hasLiveAudio(snapshot.state) || !snapshot.preview) {
        return
      }
      previewView = view
      publish({ preview: { open: true } })
      try {
        const { preview } = await bridge({ action: 'previewOpen', callId, labels: view.labels })
        if (closed || previewView !== view) {
          return
        }
        if (preview?.open) {
          void syncPreview(view)
        } else {
          endPreview(preview?.error)
        }
      } catch {
        if (!closed && previewView === view) {
          endPreview('error')
        }
      }
    },
    closePreview,
    shareFrame: (jpeg: string) =>
      !closed && hasLiveAudio(snapshot.state) ? frames.share(jpeg) : undefined,
    cancelFrame: frames.cancel,
    cancelTask: (id: string) => {
      if (!closed && snapshot.task?.id === id) {
        void rpc.cancelTask(id).catch(() => undefined)
      }
    },
    async toggleSpeaker() {
      if (closed || !hasLiveAudio(snapshot.state) || settingSpeaker) {
        return
      }
      settingSpeaker = true
      const enabled = !snapshot.speaker
      try {
        const { state } = await bridge({ action: 'speaker', callId, enabled })
        if (!closed && hasLiveAudio(state)) {
          publish({ speaker: enabled })
        }
      } finally {
        settingSpeaker = false
      }
    }
  }
}
