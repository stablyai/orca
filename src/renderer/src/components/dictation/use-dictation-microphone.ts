import { useCallback, useEffect, useRef, type RefObject } from 'react'
import type { VoiceSettings } from '../../../../shared/speech/speech-types'
import type { useAudioCapture } from './use-audio-capture'
import type { createNativeAudioRecording } from './native-audio-recording'
import type { NativeAudioTarget } from './native-audio-target'
import type { createDictationKeptRecording } from './dictation-kept-recording'
import {
  showCloudLimitToast,
  showMicrophoneDisconnectedToast,
  showMicrophoneFallbackToast,
  showNoSpeechDetectedToast,
  showSpeechErrorToast
} from './dictation-toasts'

type CaptureRequest = {
  sessionId: string
  recording: ReturnType<typeof createNativeAudioRecording> | null
  kept: ReturnType<typeof createDictationKeptRecording> | null
  isCurrent: () => boolean
  stopQueued: () => boolean
  stopDictation: () => Promise<void>
}

export function useDictationMicrophone(
  startCapture: ReturnType<typeof useAudioCapture>['start'],
  voice: VoiceSettings | undefined
) {
  // Push-to-talk restarts per utterance; report a missing preferred microphone once per preference.
  const micFallbackNotifiedForRef = useRef<string | null>(null)

  return useCallback(
    async ({
      sessionId,
      recording,
      kept,
      isCurrent,
      stopQueued,
      stopDictation
    }: CaptureRequest) => {
      // Capture and buffer before slow worker startup so speech during model load is retained.
      const preferredMicrophoneDeviceId = voice?.microphoneDeviceId ?? null
      const captureResult = await startCapture({
        captureOnly: !!recording,
        bufferAudio: !!kept,
        sessionId,
        microphoneDeviceId: preferredMicrophoneDeviceId,
        microphoneDeviceLabel: voice?.microphoneDeviceLabel ?? null,
        onFrame: recording?.keep ?? kept?.keep,
        onCaptureLost: () => {
          if (isCurrent()) {
            showMicrophoneDisconnectedToast()
            void stopDictation()
          }
        },
        onAudioLimitReached: () => {
          kept?.reachedHostLimit()
          if (isCurrent()) {
            showCloudLimitToast()
            void stopDictation()
          }
        }
      })
      if (!isCurrent()) {
        return
      }
      if (captureResult?.fellBackToDefaultMicrophone) {
        // Suppress fallback notices when a queued stop will tear down this startup capture.
        if (!stopQueued() && micFallbackNotifiedForRef.current !== preferredMicrophoneDeviceId) {
          micFallbackNotifiedForRef.current = preferredMicrophoneDeviceId
          showMicrophoneFallbackToast()
        }
      } else {
        micFallbackNotifiedForRef.current = null
      }
    },
    [startCapture, voice]
  )
}

export function bindNativeAudio(
  target: NativeAudioTarget,
  recording: ReturnType<typeof createNativeAudioRecording>,
  cancel: () => void
) {
  const controller = new AbortController()
  const { signal } = controller
  target.lifetime.signal.addEventListener('abort', cancel, { signal })
  async function finish(): Promise<void> {
    try {
      const url = await recording.dataUrl(signal)
      if (signal.aborted) {
        return
      }
      if (url) {
        await target.send(url)
      } else {
        showNoSpeechDetectedToast()
      }
    } catch (error) {
      if (!signal.aborted) {
        showSpeechErrorToast(String(error))
      }
    }
  }
  return { controller, finish }
}

export function useCancelNativeAudioOnUnmount(
  nativeRef: RefObject<ReturnType<typeof bindNativeAudio> | null>,
  cancelDictation: () => void
): void {
  useEffect(
    () => () => {
      if (nativeRef.current) {
        cancelDictation()
      }
    },
    [nativeRef, cancelDictation]
  )
}
