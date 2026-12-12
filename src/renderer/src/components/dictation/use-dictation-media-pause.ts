import { useCallback, useEffect, useRef } from 'react'
import type { VoiceSettings } from '../../../../shared/speech/speech-types'
import {
  MEDIA_PAUSE_RESUME_DELAY_MAX_MS,
  MEDIA_PAUSE_START_DELAY_MAX_MS,
  mediaPauseDelayMs
} from '../../../../shared/speech/dictation/dictation-media-pause'
import type { StopCaptureOptions } from './use-audio-capture-stop-tail'

type MediaPauseSettings = Pick<
  VoiceSettings,
  'pauseMediaWhileDictating' | 'pauseMediaStartDelayMs' | 'pauseMediaResumeDelayMs'
>

type AudioCapture<StartOptions, StartResult> = {
  start: (options?: StartOptions) => Promise<StartResult | undefined>
  stop: (options?: StopCaptureOptions) => void
  finish: (options?: StopCaptureOptions) => Promise<void>
}

/**
 * Pauses system media while dictation records. Wraps start, stop and finish so media pauses before
 * capture begins, waits out any start delay, and resumes however the recording ends.
 */
export function useDictationMediaPause<
  StartOptions,
  StartResult,
  Capture extends Record<string, unknown>
>(
  voice: MediaPauseSettings | undefined,
  capture: Capture & AudioCapture<StartOptions, StartResult>
) {
  const { start: startAudioCapture, stop: stopAudioCapture, finish: finishAudioCapture } = capture
  // From asking main to pause until asking it to resume; main knows what actually paused.
  const heldRef = useRef(false)
  const holdTokenRef = useRef(0)
  const mountedRef = useRef(true)
  const resumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const abortStartDelayRef = useRef<(() => void) | null>(null)
  const enabled = voice?.pauseMediaWhileDictating === true
  const startDelayMs = mediaPauseDelayMs(
    voice?.pauseMediaStartDelayMs,
    MEDIA_PAUSE_START_DELAY_MAX_MS
  )
  const resumeDelayMs = mediaPauseDelayMs(
    voice?.pauseMediaResumeDelayMs,
    MEDIA_PAUSE_RESUME_DELAY_MAX_MS
  )

  const clearPendingResume = useCallback(() => {
    if (resumeTimerRef.current !== null) {
      clearTimeout(resumeTimerRef.current)
      resumeTimerRef.current = null
    }
  }, [])

  const resumeMediaNow = useCallback(() => {
    clearPendingResume()
    abortStartDelayRef.current?.()
    if (heldRef.current) {
      heldRef.current = false
      void window.api.speech.resumeMedia?.().catch(() => undefined)
    }
  }, [clearPendingResume])

  const waitStartDelay = useCallback(
    () =>
      new Promise<boolean>((resolve) => {
        const settle = (completed: boolean): void => {
          clearTimeout(timer)
          if (abortStartDelayRef.current === abort) {
            abortStartDelayRef.current = null
          }
          resolve(completed)
        }
        const abort = (): void => settle(false)
        const timer = setTimeout(() => settle(true), startDelayMs)
        abortStartDelayRef.current = abort
      }),
    [startDelayMs]
  )

  const pauseMediaBeforeCapture = useCallback(
    async (isLive: () => boolean): Promise<boolean> => {
      const pauseMedia = window.api.speech.pauseMedia
      if (!enabled || !pauseMedia) {
        resumeMediaNow()
        return true
      }
      // A dictation started during the last one's resume delay keeps media paused rather than resuming it.
      clearPendingResume()
      const token = holdTokenRef.current + 1
      holdTokenRef.current = token
      heldRef.current = true
      const stillCurrent = (): boolean =>
        mountedRef.current && holdTokenRef.current === token && isLive()

      // Wait for pause completion before opening the mic so pre-pause audio is never captured.
      const didPause = await pauseMedia().catch(() => false)
      if (!stillCurrent()) {
        if (holdTokenRef.current === token) {
          resumeMediaNow()
        }
        return false
      }
      // Media that was already paused has no fade-out left to wait out.
      if (didPause && startDelayMs > 0) {
        const waited = await waitStartDelay()
        if (!waited || !stillCurrent()) {
          if (holdTokenRef.current === token) {
            resumeMediaNow()
          }
          return false
        }
      }
      return true
    },
    [enabled, startDelayMs, clearPendingResume, resumeMediaNow, waitStartDelay]
  )

  const start = useCallback(
    async (
      options?: StartOptions,
      isLive: () => boolean = () => true
    ): Promise<StartResult | undefined> => {
      if (!(await pauseMediaBeforeCapture(isLive))) {
        return undefined
      }
      const token = holdTokenRef.current
      try {
        return await startAudioCapture(options)
      } catch (err) {
        if (holdTokenRef.current === token) {
          resumeMediaNow()
        }
        throw err
      }
    },
    [pauseMediaBeforeCapture, startAudioCapture, resumeMediaNow]
  )

  const releaseMedia = useCallback(() => {
    // Ending during the start delay drops that start, which resumes media at once.
    if (abortStartDelayRef.current) {
      abortStartDelayRef.current()
      return
    }
    if (!heldRef.current || resumeTimerRef.current !== null) {
      return
    }
    if (resumeDelayMs === 0) {
      resumeMediaNow()
      return
    }
    resumeTimerRef.current = setTimeout(resumeMediaNow, resumeDelayMs)
  }, [resumeDelayMs, resumeMediaNow])

  const stop = useCallback(
    (options?: StopCaptureOptions) => {
      stopAudioCapture(options)
      releaseMedia()
    },
    [stopAudioCapture, releaseMedia]
  )

  const finish = useCallback(
    async (options?: StopCaptureOptions) => {
      const token = holdTokenRef.current
      await finishAudioCapture(options)
      // A dictation that started while this stop was finishing owns the hold now.
      if (holdTokenRef.current === token) {
        releaseMedia()
      }
    },
    [finishAudioCapture, releaseMedia]
  )

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      holdTokenRef.current += 1
      resumeMediaNow()
    }
  }, [resumeMediaNow])

  return { ...capture, start, stop, finish }
}
