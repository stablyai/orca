import { useRef, useCallback, useState } from 'react'
import {
  type bindNativeAudio,
  finishNativeAudio,
  prepareNativeAudioSession,
  resolveNativeAudioTarget,
  useDictationMicrophone,
  useCancelNativeAudioOnUnmount
} from './use-dictation-microphone'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAudioCapture } from '@/components/dictation/use-audio-capture'
import { DictationIndicator } from './DictationIndicator'
import { captureInsertionTarget } from './dictation-insertion-target'
import { captureDictationContext } from './dictation-context'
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
  showDictationDisabledToast,
  showDictationNoModelToast,
  dictationStartFailureKind,
  showDictationStartErrorToast,
  type DictationFailureKind,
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

export function DictationController() {
  const dictationState = useAppStoreKey('dictationState')
  const setDictationState = appStoreActions.setDictationState
  const setLiveText = appStoreActions.setLiveText
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const voice = useAppStoreKey('settings', (settings) => settings?.voice)
  const terminalShortcutPolicy = useAppStoreKey('settings', (s) => s?.terminalShortcutPolicy)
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
  const nativeRef = useRef<ReturnType<typeof bindNativeAudio> | null>(null)
  // Inserts the current session's finals where dictation started.
  const deliverRef = useRef<((text: string) => void) | null>(null)
  const [stoppedSessions] = useState(createDictationStoppedSessions)
  const openCapture = useDictationMicrophone(startCapture, voice)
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
  const { setupTarget, closeSetup, hasPendingStart, invalidatePendingStart, readyToRecord } =
    useDictationSpeechModelSetup(voice, isIdle, setPillAnchor)
  const queuedSend = useDictationQueuedSend(sessionRef, keptRef)
  const { clear: clearQueuedSend, release: releaseQueuedSend } = queuedSend
  const cleanup = useDictationCleanup(keptRef)
  const { land: landCleanup, interrupt: interruptCleanup } = cleanup

  const dispatch = useCallback(
    (event: DictationSessionEvent): DictationSession => {
      const previous = sessionRef.current
      const next = transitionDictationSession(previous, event)
      sessionRef.current = next
      if (next.sessionId === null) {
        deliverRef.current = null
        nativeRef.current?.controller.abort()
        nativeRef.current = null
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
        if (next.phase === 'idle' || next.phase === 'error') {
          clearQueuedSend()
        }
        if (next.phase !== 'error') {
          setFailure(null)
        }
      }
      return next
    },
    [setDictationState, setLiveText, clearQueuedSend]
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
      if (nativeRef.current) {
        await finishNativeAudio(nativeRef.current, () => sessionRef.current.run === run, dispatch)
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
    const native = nativeRef.current
    if (dispatch({ type: 'cancel' }) === previous || previous.sessionId === null) {
      return
    }
    stopCapture()
    if (!native) {
      void stoppedSessions.cancel(previous.sessionId)
    }
  }, [dispatch, stopCapture, stoppedSessions, invalidatePendingStart, interruptCleanup])

  useCancelNativeAudioOnUnmount(nativeRef, cancelDictation)

  const stopDictation = useCallback(async () => {
    invalidatePendingStart()
    const previous = sessionRef.current
    const next = dispatch({ type: 'stop' })
    if (next === previous) {
      return
    }
    if (previous.phase === 'starting' && !nativeRef.current) {
      // Startup finishes once the engine is up, so the buffered words land.
      void finishCapture({ preserveBufferedAudio: true })
      return
    }
    await finishDictationSession(next)
  }, [dispatch, finishCapture, finishDictationSession, invalidatePendingStart])

  const startDictation = useCallback(async () => {
    if (!canStartDictation(sessionRef.current.phase)) {
      return
    }
    if (!voice?.enabled) {
      showDictationDisabledToast()
      return
    }

    const insertionTarget = captureInsertionTarget()
    const context = captureDictationContext()
    const target = resolveNativeAudioTarget()
    const modelId = voice.sttModel
    if (target) {
      invalidatePendingStart()
      closeSetup()
    } else if (!modelId) {
      showDictationNoModelToast()
      return
    } else if (!(await readyToRecord(voice)) || !canStartDictation(sessionRef.current.phase)) {
      return
    }

    const { run, sessionId } = dispatch({ type: 'start' })
    if (sessionId === null) {
      return
    }
    const isCurrent = (): boolean => sessionRef.current.run === run
    const prepared = target
      ? prepareNativeAudioSession(target, voice, stopDictation, cancelDictation)
      : null
    let kept: ReturnType<typeof createDictationKeptRecording> | null = null
    if (prepared) {
      nativeRef.current = prepared.native
    } else {
      const deliver = createDictationTranscriptDelivery(shouldHoldForCleanup())
      const keptRecording = createDictationKeptRecording(insertionTarget, deliver, context)
      kept = keptRecording
      deliverRef.current = (text) => deliver(text, keptRecording.target)
    }
    keptRef.current = kept
    setRecordingKey((key) => key + 1)
    captureInterrupted.current = false
    setCaptureLive(false)
    setPillAnchor(dictationPillAnchorFor(insertionTarget))

    // A stop that arrived while starting is still this run's stop.
    const stopQueued = (): boolean => isCurrent() && sessionRef.current.phase === 'stopping'

    try {
      await openCapture({
        sessionId,
        recording: prepared?.recording ?? null,
        kept,
        isCurrent,
        stopQueued,
        stopDictation,
        captureInterrupted
      })
      if (!isCurrent()) {
        return
      }
      if (stopQueued()) {
        if (!kept) {
          return
        }
        stopCapture({ preserveBufferedAudio: true })
      }
      setCaptureLive(true)
      if (kept && modelId) {
        await window.api.speech.startDictation(modelId, context, sessionId)
        if (isCurrent()) {
          await flushBufferedAudio()
        }
        if (!isCurrent()) {
          await stoppedSessions.cancel(sessionId)
          return
        }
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
      stopCapture()
      if (kept) {
        await stoppedSessions.cancel(sessionId)
      }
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
    cancelDictation,
    invalidatePendingStart,
    closeSetup,
    dispatch,
    openCapture,
    flushBufferedAudio,
    stopCapture,
    stopDictation,
    finishDictationSession,
    stoppedSessions,
    recordFeatureInteraction,
    showFailure,
    readyToRecord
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
    canStartDictation: () => canStartDictation(sessionRef.current.phase),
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
    currentSessionId: () => (nativeRef.current ? null : sessionRef.current.sessionId),
    onLiveText: setLiveText,
    onFinal: (text) => {
      dispatch({ type: 'final-text' })
      deliverRef.current?.(text)
    },
    onStopped: (sessionId) => stoppedSessions.record(sessionId),
    onError: (sessionId, error) => {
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
      setup={setupTarget}
      onSetupClose={closeSetup}
    />
  )
}
