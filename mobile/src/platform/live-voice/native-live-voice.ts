import { requireOptionalNativeModule, type NativeModule } from 'expo-modules-core'
import { Alert, Platform } from 'react-native'
import { translate } from '../../i18n/mobile-i18n'
import {
  hasLiveAudio,
  liveVoiceParamsSchema,
  type LiveVoiceBridgeResult,
  type LiveVoiceState
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-live-voice-verb'

type NativeCallEvent = {
  callId: string
  state: LiveVoiceState
  detail?: string
}

type NativePreviewState = {
  open: boolean
  error?: 'denied' | 'error'
  snap?: { seq: number; jpeg: string }
}

declare class OrcaLiveVoiceModule extends NativeModule<{
  onCallStatus: (event: NativeCallEvent) => void
}> {
  readonly supportsFrame?: boolean
  readonly supportsPreview?: boolean
  openPreview(
    callId: string,
    snap: string,
    flip: string,
    close: string,
    move: string
  ): Promise<NativePreviewState>
  syncPreview(
    callId: string,
    status: string,
    canSnap: boolean,
    ack: number,
    keepClear: number
  ): Promise<NativePreviewState>
  /** Older app shells return nothing. */
  closePreview(callId: string): Promise<NativePreviewState | undefined>
  captureFrame(callId: string, cancel: string, capture: string, mic: string): Promise<string>
  cameraSettings(): Promise<void>
  prepare(callId: string): Promise<string | null>
  answer(callId: string, sdp: string): Promise<void>
  setSpeaker(callId: string, enabled: boolean): Promise<void>
  stop(callId: string): Promise<void>
}

const nativeVoice =
  Platform.OS === 'ios' ? requireOptionalNativeModule<OrcaLiveVoiceModule>('OrcaLiveVoice') : null

type Call = {
  id: string
  result: LiveVoiceBridgeResult
  ended?: string
  timer?: ReturnType<typeof setTimeout>
  removeStatusListener?: () => void
}

let owner: Call | null = null

export function isNativeLiveVoiceBusy(): boolean {
  return owner !== null
}

function confirmLiveVoice(): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      translate('chat.liveVoice.consentTitle', 'Start live voice?'),
      translate(
        'chat.liveVoice.consent',
        'Starting voice sends microphone audio and recent messages from the voice chat to OpenAI through Codex. Codex does what you ask with its own tools.'
      ),
      [
        {
          text: translate('chat.liveVoice.cancel', 'Cancel'),
          style: 'cancel',
          onPress: () => resolve(false)
        },
        {
          text: translate('chat.liveVoice.start', 'Start live voice'),
          onPress: () => resolve(true)
        }
      ]
    )
  })
}

export function createNativeLiveVoiceServer(active: boolean, dictationBusy: () => boolean) {
  let current: Call | null = null
  let disposed = false

  function stop(call: Call, state: LiveVoiceState, ended: string = state) {
    call.ended ??= ended
    clearTimeout(call.timer)
    call.removeStatusListener?.()
    call.removeStatusListener = undefined
    call.result = { state }
    if (owner === call) {
      owner = null
      void nativeVoice?.stop(call.id).catch(() => undefined)
    }
  }

  function refreshLease(call: Call) {
    clearTimeout(call.timer)
    // A page that crashes or loses its bridge cannot leave native capture running.
    call.timer = setTimeout(() => stop(call, 'disconnected', 'chat-page-unresponsive'), 7_000)
  }

  async function prepare(call: Call, native: OrcaLiveVoiceModule) {
    const confirmed = await confirmLiveVoice()
    if (owner !== call) {
      return
    }
    if (!confirmed) {
      stop(call, 'cancelled')
      return
    }
    const listener = native.addListener('onCallStatus', ({ callId, state, detail }) => {
      if (callId !== call.id || owner !== call) {
        return
      }
      if (hasLiveAudio(state)) {
        call.result = { state, camera: native.supportsFrame === true }
        refreshLease(call)
      } else {
        stop(call, state, detail)
      }
    })
    call.removeStatusListener = () => listener.remove()
    const sdp = await native.prepare(call.id)
    if (owner === call && sdp) {
      call.result = { state: 'pending', sdp }
      refreshLease(call)
    } else if (owner === call) {
      stop(call, 'connect')
    }
  }

  return {
    async serve(raw: unknown): Promise<LiveVoiceBridgeResult> {
      if (!nativeVoice || !active || disposed) {
        return { state: 'unsupported' }
      }
      const params = liveVoiceParamsSchema.parse(raw)
      if (params.action === 'support') {
        return { state: 'idle' }
      }
      if (params.action === 'prepare') {
        if (current?.id === params.callId) {
          return current.result
        }
        if (owner || dictationBusy()) {
          return { state: 'busy' }
        }
        const call: Call = { id: params.callId, result: { state: 'pending' } }
        current = call
        owner = call
        void prepare(call, nativeVoice).catch(() => {
          if (owner === call) {
            stop(call, 'connect')
          }
        })
        return call.result
      }
      if (current?.id !== params.callId) {
        return { state: 'idle' }
      }
      const call = current
      if (params.action === 'explain') {
        return { state: call.result.state, detail: call.ended }
      }
      if (
        params.action === 'previewProbe' ||
        params.action === 'previewOpen' ||
        params.action === 'previewSync' ||
        params.action === 'previewClose'
      ) {
        if (owner !== call || !hasLiveAudio(call.result.state) || !nativeVoice.supportsPreview) {
          return { ...call.result, preview: { open: false } }
        }
        let preview: NativePreviewState = { open: false }
        if (params.action === 'previewProbe') {
          return { ...call.result, preview }
        }
        if (params.action === 'previewOpen') {
          const { snap, flip, close, move } = params.labels
          preview = await nativeVoice.openPreview(call.id, snap, flip, close, move)
        } else if (params.action === 'previewSync') {
          preview = await nativeVoice.syncPreview(
            call.id,
            params.status,
            params.canSnap,
            params.ack,
            params.keepClear
          )
        } else {
          preview = (await nativeVoice.closePreview(call.id)) ?? preview
        }
        return { ...call.result, preview }
      }
      if (params.action === 'stop') {
        stop(call, 'idle')
      } else if (owner === call) {
        if (
          params.action === 'captureFrame' &&
          hasLiveAudio(call.result.state) &&
          nativeVoice.supportsFrame
        ) {
          const capture = await nativeVoice.captureFrame(
            call.id,
            translate('chat.liveVoice.cancel', 'Cancel'),
            translate('chat.liveVoice.frame.capture', 'Capture'),
            translate('chat.liveVoice.frame.mic', 'Microphone live · nothing is sent yet')
          )
          if (owner === call && hasLiveAudio(call.result.state)) {
            if (
              capture === 'denied' ||
              capture === 'timeout' ||
              capture === 'cancel' ||
              capture === 'error' ||
              capture.startsWith('/9j/')
            ) {
              return { ...call.result, capture }
            }
          }
        } else if (
          params.action === 'cameraSettings' &&
          hasLiveAudio(call.result.state) &&
          nativeVoice.supportsFrame
        ) {
          await nativeVoice.cameraSettings()
        } else if (
          params.action === 'answer' &&
          call.result.state === 'pending' &&
          call.result.sdp
        ) {
          call.result = { state: 'pending' }
          await nativeVoice.answer(call.id, params.sdp)
        } else if (params.action === 'speaker' && hasLiveAudio(call.result.state)) {
          await nativeVoice.setSpeaker(call.id, params.enabled)
        }
        if (call.timer) {
          refreshLease(call)
        }
      }
      return call.result
    },
    dispose() {
      disposed = true
      if (current) {
        stop(current, 'idle')
      }
    }
  }
}
