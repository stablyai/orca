import { useCallback, useEffect, useRef, type RefObject } from 'react'
import type { VoiceSettings } from '../../../../shared/speech/speech-types'
import type { useAudioCapture } from './use-audio-capture'
import { createNativeAudioRecording } from './native-audio-recording'
import { getNativeAudioTarget, type NativeAudioTarget } from './native-audio-target'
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
  captureInterrupted: RefObject<boolean>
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
      stopDictation,
      captureInterrupted
    }: CaptureRequest) => {
      // Capture and buffer before slow worker startup so speech during model load is retained.
      const preferredMicrophoneDeviceId = voice?.microphoneDeviceId ?? null
      await startCapture({
        captureOnly: !!recording,
        bufferAudio: !!kept,
        sessionId,
        microphoneDeviceId: preferredMicrophoneDeviceId,
        microphoneDeviceLabel: voice?.microphoneDeviceLabel ?? null,
        onFrame: recording?.keep ?? kept?.keep,
        onMicrophoneSelected: (fellBack) => {
          if (!fellBack) {
            micFallbackNotifiedForRef.current = null
          } else if (
            !stopQueued() &&
            micFallbackNotifiedForRef.current !== preferredMicrophoneDeviceId
          ) {
            micFallbackNotifiedForRef.current = preferredMicrophoneDeviceId
            showMicrophoneFallbackToast()
          }
        },
        onInterrupted: () => {
          captureInterrupted.current = true
        },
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
    },
    [startCapture, voice]
  )
}

export function resolveNativeAudioTarget(): NativeAudioTarget | null {
  return getNativeAudioTarget(document.activeElement) ?? null
}

export function prepareNativeAudioSession(
  target: NativeAudioTarget,
  voice: VoiceSettings,
  stopDictation: () => Promise<void>,
  cancelDictation: () => void
) {
  const recording = createNativeAudioRecording(() => void stopDictation(), voice)
  const native = bindNativeAudio(target, recording, cancelDictation)
  return { recording, native }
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

export async function finishNativeAudio(
  native: ReturnType<typeof bindNativeAudio>,
  isCurrent: () => boolean,
  dispatch: (event: { type: 'ended' }) => unknown
): Promise<void> {
  await native.finish()
  if (isCurrent()) {
    dispatch({ type: 'ended' })
  }
}
