import { useRef, useCallback, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAudioCapture } from '@/components/dictation/use-audio-capture'
import { DictationIndicator } from './DictationIndicator'
import { captureInsertionTarget } from './dictation-insertion-target'
import { captureDictationContext } from './dictation-context'
import { watchRecordingForTakeover } from './dictation-composer-takeover'
import { dictationPillAnchorFor, type DictationPillAnchor } from './dictation-pill-anchor'
import {
  canRetryDictation,
  createDictationKeptRecording,
  type DictationKeptRecording
} from './dictation-kept-recording'
import { useDictationRetry } from './use-dictation-retry'
import { useDictationControls } from './use-dictation-controls'
import { useDictationQueuedSend } from './use-dictation-queued-send'
import { createDictationTranscriptDelivery } from './dictation-transcript-delivery'
import { createDictationStoppedSessions } from './dictation-stopped-sessions'
import {
  showDictationNoModelToast,
  showCloudLimitToast,
  dictationStartFailureKind,
  showDictationStartErrorToast,
  type DictationFailureKind,
  showMicrophoneDisconnectedToast,
  showMicrophoneFallbackToast,
  showNoSpeechDetectedToast,
  showSpeechErrorToast
} from './dictation-toasts'
import { useHoldDictationGesture } from './use-hold-dictation-gesture'
import { publishDictationMeter } from './dictation-meter-store'
import { useDictationSilenceStop } from './use-dictation-silence-stop'
import { stopAfterSilenceSeconds } from '../../../../shared/speech/dictation/dictation-silence-stop'
import { useDictationSpeechEvents } from './use-dictation-speech-events'
import { useDictationSpeechModelSetup } from './use-dictation-speech-model-setup'
import { shouldHoldForCleanup, useDictationCleanup } from './use-dictation-cleanup'
import { NO_DICTATION_LIVE_TEXT } from '@/store/slices/dictation/dictation'
import {
  canStartDictation,
  initialDictationSession,
  isDictationUnderway,
  transitionDictationSession,
  type DictationSession,
  type DictationSessionEvent
} from './dictation-session-machine'
import { appStoreActions } from '@/store/actions'

export function DictationController({ onFirstRunEnd }: { onFirstRunEnd?: () => void }) {
  const dictationState = useAppStoreKey('dictationState')
  const setDictationState = appStoreActions.setDictationState
  const setLiveText = appStoreActions.setLiveText
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const voice = useAppStoreKey('settings', (settings) => settings?.voice)
  const terminalShortcutPolicy = useAppStoreKey(
    'settings',
    (settings) => settings?.terminalShortcutPolicy
  )
  const keybindings = useAppStoreKey('keybindings')
  const {
    start: startCapture,
    stop: stopCapture,
    finish: finishCapture,
    flushBufferedAudio,
    getCapturedChunkCount,
    getLastSpeechAt
  } = useAudioCapture(publishDictationMeter)

  const sessionRef = useRef<DictationSession>(initialDictationSession)
  // Inserts the current session's finals where dictation started.
  const deliverRef = useRef<((text: string) => void) | null>(null)
  const [stoppedSessions] = useState(createDictationStoppedSessions)
  // Push-to-talk restarts per utterance; report a missing preferred microphone once per preference.
  const micFallbackNotifiedForRef = useRef<string | null>(null)
  // Reopening a device can leave a gap even when the engine returns a final transcript.
  const captureInterrupted = useRef(false)
  const [captureLive, setCaptureLive] = useState(false)
  // Holds the target pane only while the pill shows, so a closed pane isn't kept alive.
  const [pillAnchor, setPillAnchor] = useState<DictationPillAnchor | null>(null)
  // The session's audio, kept until it lands, is retried, dismissed or replaced.
  const keptRef = useRef<DictationKeptRecording | null>(null)
  const [failure, setFailure] = useState<DictationFailureKind | null>(null)
  // A new recording gets a fresh pill (timer and all); a retry keeps the one it failed in.
  const [recordingKey, setRecordingKey] = useState(0)
  const isIdle = useCallback(() => sessionRef.current.phase === 'idle', [])
  const { setup, setupTarget, closeSetup, hasPendingStart, invalidatePendingStart, readyToRecord } =
    useDictationSpeechModelSetup(voice, isIdle, setPillAnchor, onFirstRunEnd)
  const queuedSend = useDictationQueuedSend(sessionRef, keptRef)
  const { follow: followQueuedSend, release: releaseQueuedSend, takeOverAutoSend } = queuedSend
  const cleanup = useDictationCleanup(keptRef)
  const { land: landCleanup, interrupt: interruptCleanup } = cleanup

  const dispatch = useCallback(
    (event: DictationSessionEvent): DictationSession => {
      const previous = sessionRef.current
      const next = transitionDictationSession(previous, event)
      sessionRef.current = next
      if (next.sessionId === null) {
        deliverRef.current = null
      }
      if (next.sessionId !== previous.sessionId) {
        setLiveText(NO_DICTATION_LIVE_TEXT)
      }
      if (next.phase !== previous.phase) {
        setDictationState(next.phase)
        if (next.phase === 'idle') {
          setPillAnchor(null)
          keptRef.current = null
        }
        followQueuedSend(next)
        if (next.phase !== 'error') {
          setFailure(null)
        }
      }
      return next
    },
    [setDictationState, setLiveText, followQueuedSend]
  )

  const finishDictationSession = useCallback(
    async ({ run, sessionId }: DictationSession, beforeEnd?: () => void) => {
      if (sessionId === null) {
        return
      }
      await finishCapture()
      // A speech error during the tail already tore this session down; a newer one may be current now.
      if (sessionRef.current.run !== run) {
        return
      }
      const stopped = await stoppedSessions.finish(sessionId)
      if (sessionRef.current.run !== run) {
        return
      }
      beforeEnd?.()
      await landCleanup()
      if (sessionRef.current.run !== run) {
        return
      }
      // Read the current preview after cleanup so a late final takes precedence.
      const preview = useAppStore.getState().liveText.tentative.trim()
      if (preview && keptRef.current?.target?.kind === 'composer') {
        deliverRef.current?.(preview)
      } else if (!sessionRef.current.heardFinalText && getCapturedChunkCount() > 0) {
        showNoSpeechDetectedToast()
      }
      await releaseQueuedSend(
        run,
        stopped && !preview && !captureInterrupted.current && sessionRef.current.heardFinalText
      )
      if (sessionRef.current.run === run) {
        dispatch({ type: 'ended' })
      }
    },
    [
      dispatch,
      finishCapture,
      getCapturedChunkCount,
      stoppedSessions,
      releaseQueuedSend,
      landCleanup
    ]
  )

  /** The error pill when the recording can be retried; otherwise the toast, as nothing is left to retry. */
  const showFailure = useCallback(
    (kind: DictationFailureKind | null, showToast: () => void) => {
      interruptCleanup()
      dispatch({ type: 'fail' })
      if (kind && canRetryDictation(keptRef.current)) {
        setFailure(kind)
        return
      }
      showToast()
      dispatch({ type: 'ended' })
    },
    [dispatch, interruptCleanup]
  )

  // Words that already landed stay; the engine drops the rest instead of transcribing it.
  const cancelDictation = useCallback(() => {
    // ✕ while cleaning up skips cleanup; the words then land as heard.
    if (interruptCleanup()) {
      return
    }
    invalidatePendingStart()
    if (sessionRef.current.phase === 'error') {
      dispatch({ type: 'ended' })
      return
    }
    const previous = sessionRef.current
    if (dispatch({ type: 'cancel' }) === previous || previous.sessionId === null) {
      return
    }
    stopCapture()
    void stoppedSessions.cancel(previous.sessionId)
  }, [dispatch, stopCapture, stoppedSessions, invalidatePendingStart, interruptCleanup])

  const stopDictation = useCallback(async () => {
    invalidatePendingStart()
    const previous = sessionRef.current
    const next = dispatch({ type: 'stop' })
    if (next === previous) {
      return
    }
    if (previous.phase === 'starting') {
      // Startup finishes once the engine is up, so the buffered words land.
      void finishCapture({ preserveBufferedAudio: true })
      return
    }
    await finishDictationSession(next)
  }, [dispatch, finishCapture, finishDictationSession, invalidatePendingStart])

  const startDictation = useCallback(async () => {
    // A new dictation during the countdown keeps the draft; that session has already finished.
    if (takeOverAutoSend()) {
      dispatch({ type: 'ended' })
    }
    if (!canStartDictation(sessionRef.current.phase)) {
      return
    }

    const modelId = voice?.sttModel
    if (!modelId || !voice?.enabled) {
      if (!setup()) {
        showDictationNoModelToast()
      }
      return
    }

    const insertionTarget = captureInsertionTarget()
    const context = captureDictationContext()
    if (!(await readyToRecord(voice)) || !canStartDictation(sessionRef.current.phase)) {
      return
    }

    const { run, sessionId } = dispatch({ type: 'start' })
    if (sessionId === null) {
      return
    }
    const isCurrent = (): boolean => sessionRef.current.run === run
    const deliver = createDictationTranscriptDelivery(shouldHoldForCleanup())
    const kept = createDictationKeptRecording(insertionTarget, deliver, context)
    deliverRef.current = (text) => deliver(text, kept.target)
    keptRef.current = kept
    // From the start: words buffered while the engine loads count down too, so typing then keeps a draft.
    watchRecordingForTakeover(kept, voice.autoSendAfterDictation === true)
    setRecordingKey((key) => key + 1)
    captureInterrupted.current = false
    setCaptureLive(false)
    setPillAnchor(dictationPillAnchorFor(insertionTarget))

    // A stop that arrived while starting is still this run's stop.
    const stopQueued = (): boolean => isCurrent() && sessionRef.current.phase === 'stopping'
    // Capture ended the recording before the user did; its words still land, but only as a draft.
    const stopEarly = (markCutOff: () => void, showToast: () => void): void => {
      markCutOff()
      if (isCurrent()) {
        showToast()
        void stopDictation()
      }
    }
    try {
      // Capture and buffer before slow worker startup so speech during model load is retained.
      const preferredMicrophoneDeviceId = voice?.microphoneDeviceId ?? null
      await startCapture({
        bufferAudio: true,
        sessionId,
        microphoneDeviceId: preferredMicrophoneDeviceId,
        microphoneDeviceLabel: voice?.microphoneDeviceLabel ?? null,
        onFrame: kept.keep,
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
        onCaptureLost: () => stopEarly(kept.lostAudio, showMicrophoneDisconnectedToast),
        onAudioLimitReached: () => stopEarly(kept.reachedHostLimit, showCloudLimitToast),
        onAudioDropped: kept.lostAudio,
        trackFeed: kept.feeds.track
      })
      if (!isCurrent()) {
        return
      }
      if (stopQueued()) {
        stopCapture({ preserveBufferedAudio: true })
      }
      setCaptureLive(true)

      await window.api.speech.startDictation(modelId, context, sessionId)
      if (isCurrent()) {
        await flushBufferedAudio()
      }
      if (!isCurrent()) {
        await stoppedSessions.cancel(sessionId)
        return
      }
      if (dispatch({ type: 'engine-ready' }).phase === 'stopping') {
        await finishDictationSession(sessionRef.current)
        return
      }
      recordFeatureInteraction('voice-dictation')
    } catch (err) {
      if (!isCurrent()) {
        return
      }
      // A failure before the user's Stop cut the speech short, so a Retry of it lands as a draft.
      if (isDictationUnderway(sessionRef.current.phase)) {
        kept.lostAudio()
      }
      stopCapture()
      await stoppedSessions.cancel(sessionId)
      if (!isCurrent()) {
        return
      }
      const message = String(err)
      if (message.includes('dictation_canceled')) {
        dispatch({ type: 'cancel' })
        return
      }
      showFailure(dictationStartFailureKind(message), () => showDictationStartErrorToast(message))
    }
  }, [
    voice,
    dispatch,
    startCapture,
    flushBufferedAudio,
    stopCapture,
    stopDictation,
    finishDictationSession,
    stoppedSessions,
    recordFeatureInteraction,
    showFailure,
    setup,
    readyToRecord,
    takeOverAutoSend
  ])

  const retryDictation = useDictationRetry({
    modelId: voice?.sttModel,
    sessionRef,
    keptRef,
    deliverRef,
    dispatch,
    finish: finishDictationSession,
    showFailure
  })

  const toggleDictation = useCallback(() => {
    // A second press while the model check runs takes the first one back.
    if (hasPendingStart()) {
      invalidatePendingStart()
      return
    }
    if (isDictationUnderway(sessionRef.current.phase)) {
      void stopDictation()
    } else {
      void startDictation()
    }
  }, [startDictation, stopDictation, hasPendingStart, invalidatePendingStart])

  useDictationControls(voice, dictationState, {
    start: () => void startDictation(),
    stop: () => void stopDictation(),
    cancel: cancelDictation,
    toggle: toggleDictation,
    retry: () => void retryDictation(),
    handleEnter: queuedSend.handleEnter,
    // The error pill leaves Esc to Settings and dialogs; only its ✕ discards the recording.
    escCancels: () => hasPendingStart() || !canStartDictation(sessionRef.current.phase)
  })

  const { isHolding } = useHoldDictationGesture({
    canStartDictation: () => queuedSend.canStart(sessionRef.current.phase),
    isDictationUnderway: () => isDictationUnderway(sessionRef.current.phase),
    keybindings,
    voice,
    terminalShortcutPolicy,
    startDictation,
    stopDictation
  })

  useDictationSilenceStop(
    dictationState === 'listening',
    voice?.dictationMode,
    stopAfterSilenceSeconds(voice),
    getLastSpeechAt,
    isHolding,
    () => void stopDictation()
  )

  useDictationSpeechEvents({
    currentSessionId: () => sessionRef.current.sessionId,
    onLiveText: setLiveText,
    onFinal: (text) => {
      dispatch({ type: 'final-text' })
      deliverRef.current?.(text)
    },
    onStopped: (sessionId) => stoppedSessions.record(sessionId),
    onError: (sessionId, error) => {
      // As in startDictation: an error while still recording leaves a Retry that lands as a draft.
      if (keptRef.current && isDictationUnderway(sessionRef.current.phase)) {
        keptRef.current.cutOff = true
      }
      const { run } = dispatch({ type: 'abandon' })
      stopCapture()
      void (async () => {
        await stoppedSessions.finish(sessionId)
        if (sessionRef.current.run !== run) {
          return
        }
        showFailure('transcribe', () => showSpeechErrorToast(error))
      })()
    }
  })

  return (
    <DictationIndicator
      key={recordingKey}
      captureLive={captureLive}
      anchor={pillAnchor}
      failure={failure}
      queued={queuedSend.queuedKind}
      cleanup={cleanup}
      autoSend={queuedSend.autoSend}
      setup={setupTarget}
      onSetupClose={closeSetup}
    />
  )
}
