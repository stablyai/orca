import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import type { VoiceSettings } from '#shared/speech/speech-types'
import {
  buildAudioCaptureConstraints,
  listVoiceMicrophoneDevices,
  resolveMicrophoneDevice
} from '@/components/dictation/microphone-devices'

export type VoiceChat = { target: RuntimeClientTarget; sessionId: string; fence: number }

export async function connectCodexVoice(
  chat: VoiceChat,
  microphone: VoiceSettings | undefined,
  signal: AbortSignal,
  connected: () => void,
  fail: () => void
): Promise<void> {
  const permission = await window.api.developerPermissions.request({ id: 'microphone' })
  if (signal.aborted) {
    return
  }
  if (permission.status !== 'granted' && permission.status !== 'unsupported') {
    throw new Error('Microphone access denied')
  }

  const devices = microphone?.microphoneDeviceId
    ? await navigator.mediaDevices.enumerateDevices().then(listVoiceMicrophoneDevices, () => null)
    : null
  const input = resolveMicrophoneDevice({
    devices,
    preferredDeviceId: microphone?.microphoneDeviceId,
    preferredDeviceLabel: microphone?.microphoneDeviceLabel
  })
  if (signal.aborted) {
    return
  }
  if (input.kind === 'missing') {
    throw new Error('Selected microphone is unavailable')
  }
  const stream = await navigator.mediaDevices.getUserMedia(
    buildAudioCaptureConstraints(input.deviceId)
  )
  const release = (): void => stream.getTracks().forEach((track) => track.stop())
  if (signal.aborted) {
    release()
    return
  }
  signal.addEventListener('abort', release, { once: true })
  const mic = stream.getAudioTracks()[0]
  if (!mic || mic.readyState === 'ended') {
    throw new Error('No microphone')
  }
  mic.onended = fail

  const peer = new RTCPeerConnection()
  const audio = new Audio()
  const timeout = setTimeout(fail, 25000)
  signal.addEventListener(
    'abort',
    () => {
      clearTimeout(timeout)
      peer.close()
      audio.pause()
      audio.srcObject = null
    },
    { once: true }
  )
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'connected') {
      clearTimeout(timeout)
      connected()
    } else if (peer.connectionState === 'failed' || peer.connectionState === 'disconnected') {
      fail()
    }
  }
  peer.ontrack = ({ track }) => {
    if (!signal.aborted && track.kind === 'audio') {
      track.onended = fail
      audio.srcObject = new MediaStream([track])
      void audio.play().catch(fail)
    }
  }
  peer.addTrack(mic, stream)
  peer.createDataChannel('oai-events')
  const offer = await peer.createOffer()
  await peer.setLocalDescription(offer)
  if (signal.aborted) {
    return
  }
  const subscription = await subscribeRuntimeRpc(
    chat.target,
    'agentSession.codexVoice',
    { sessionId: chat.sessionId, fence: chat.fence, sdp: offer.sdp },
    {
      onEvent: (answer) => {
        if (typeof answer !== 'string') {
          fail()
        } else if (!signal.aborted) {
          void peer.setRemoteDescription({ type: 'answer', sdp: answer }).catch(fail)
        }
      },
      onClose: fail,
      onError: fail
    }
  )
  if (signal.aborted) {
    subscription.unsubscribe()
  } else {
    signal.addEventListener('abort', () => subscription.unsubscribe(), { once: true })
  }
}
