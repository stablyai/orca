import { useCallback, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { usePhoneDictationReady } from '../hooks/use-phone-dictation-ready'
import {
  dictationMicHidden,
  dictationNeedsSetup,
  fetchDictationSetup
} from '../dictation/mobile-dictation-setup'
import type { MobileSessionFeedbackCapabilitiesModel } from './use-mobile-session-feedback-capabilities'
import type { DictationTerm } from '../../../src/shared/speech/dictation/dictation-dictionary'
import {
  DEFAULT_STOP_AFTER_SILENCE_SECONDS,
  stopAfterSilenceSeconds,
  type StopAfterSilenceSeconds
} from '../../../src/shared/speech/dictation/dictation-silence-stop'
import { mobileDictationAutoSendDelayMs } from '../dictation/mobile-dictation-auto-send'

// The computer's dictation settings as this session reads them: mic shown, mode, filler switch, auto-send, and whether setup is needed first.
export function useMobileSessionDictationSetup(
  scope: Pick<
    MobileSessionFeedbackCapabilitiesModel,
    | 'client'
    | 'connState'
    | 'worktreeId'
    | 'setShowDictationSetup'
    | 'setDictationMode'
    | 'setDictationEnabled'
  >
) {
  const { client, connState, worktreeId, setShowDictationSetup, setDictationMode } = scope
  const { setDictationEnabled } = scope
  // The phone's own recognizer needs no computer setup, and chat inserts its words on the phone.
  const phoneDictation = usePhoneDictationReady()
  // The host's filler switch and this worktree's terms, kept from its last setup read; fillers on until one says otherwise.
  const [removeFillerWords, setRemoveFillerWords] = useState(true)
  const [dictationTerms, setDictationTerms] = useState<DictationTerm[] | undefined>(undefined)
  const [silenceSeconds, setSilenceSeconds] = useState<StopAfterSilenceSeconds>(
    DEFAULT_STOP_AFTER_SILENCE_SECONDS
  )
  // The host's "Send when dictation ends" delay for chat dictation; null while off or unread.
  const [autoSendDelayMs, setAutoSendDelayMs] = useState<number | null>(null)
  // It sends on its own, so another host or worktree reads as off until its own setup read lands.
  const [autoSendReadFor, setAutoSendReadFor] = useState({ client, worktreeId })
  if (autoSendReadFor.client !== client || autoSendReadFor.worktreeId !== worktreeId) {
    setAutoSendReadFor({ client, worktreeId })
    setAutoSendDelayMs(null)
  }
  // Only a host setup read sets this; while false, the host's start refusal decides (older hosts, first tap before the read).
  const dictationNeedsSetupRef = useRef(false)

  const dictationSettingsReadRef = useRef(0)
  const refreshDictationMode = useCallback(async () => {
    const read = ++dictationSettingsReadRef.current
    void phoneDictation.refresh()
    if (!client || connState !== 'connected') {
      return
    }
    try {
      const setup = await fetchDictationSetup(client, worktreeId)
      if (read === dictationSettingsReadRef.current) {
        setDictationMode(setup.dictationMode)
        setRemoveFillerWords(setup.removeFillerWords !== false)
        setDictationTerms(setup.dictationTerms)
        setSilenceSeconds(stopAfterSilenceSeconds(setup))
        setAutoSendDelayMs(mobileDictationAutoSendDelayMs(setup))
        setDictationEnabled(!dictationMicHidden(setup))
        dictationNeedsSetupRef.current = dictationNeedsSetup(setup)
      }
    } catch {
      // Keep the last settings when an older host cannot report them, but never a send that may be stale.
      if (read === dictationSettingsReadRef.current) {
        setAutoSendDelayMs(null)
      }
    }
  }, [client, connState, phoneDictation.refresh, setDictationEnabled, setDictationMode, worktreeId])

  // The sheet may have changed host setup: let the host judge taps until the fresh read lands.
  const closeDictationSetup = useCallback(() => {
    setShowDictationSetup(false)
    dictationNeedsSetupRef.current = false
    void refreshDictationMode()
  }, [refreshDictationMode, setShowDictationSetup])

  useFocusEffect(
    useCallback(() => {
      void refreshDictationMode()
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') {
          void refreshDictationMode()
        }
      })
      return () => {
        // Late replies from a retired connection or focus must not rebind the mic.
        dictationSettingsReadRef.current += 1
        subscription.remove()
      }
    }, [refreshDictationMode])
  )

  return {
    phoneDictation,
    removeFillerWords,
    dictationTerms,
    silenceSeconds,
    autoSendDelayMs,
    dictationNeedsSetupRef,
    closeDictationSetup,
    refreshDictationMode
  }
}
