import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { DictationSetupPollController } from '../dictation/dictation-setup-poll-controller'
import { usePhoneDictationReady } from '../hooks/use-phone-dictation-ready'
import {
  dictationMicHidden,
  dictationNeedsSetup,
  fetchDictationSetup,
  modelPolling,
  type MobileSpeechSetup
} from '../dictation/mobile-dictation-setup'
import type { MobileSessionFeedbackCapabilitiesModel } from './use-mobile-session-feedback-capabilities'
import type { DictationTerm } from '../../../src/shared/speech/dictation/dictation-dictionary'
import {
  DEFAULT_STOP_AFTER_SILENCE_SECONDS,
  stopAfterSilenceSeconds,
  type StopAfterSilenceSeconds
} from '../../../src/shared/speech/dictation/dictation-silence-stop'

// The computer's dictation settings as this session reads them: mic shown, mode, filler switch, and whether setup is needed first.
export function useMobileSessionDictationSetup(
  scope: Pick<
    MobileSessionFeedbackCapabilitiesModel,
    | 'client'
    | 'connState'
    | 'worktreeId'
    | 'showDictationSetup'
    | 'setShowDictationSetup'
    | 'setDictationMode'
    | 'setDictationEnabled'
  >,
  inFront: boolean
) {
  const { client, connState, worktreeId, setShowDictationSetup, setDictationMode } = scope
  const { setDictationEnabled, showDictationSetup } = scope
  // The phone's own recognizer needs no computer setup, and chat inserts its words on the phone.
  const phoneDictation = usePhoneDictationReady()
  // The host's filler switch and this worktree's terms, kept from its last setup read; fillers on until one says otherwise.
  const [removeFillerWords, setRemoveFillerWords] = useState(true)
  const [dictationTerms, setDictationTerms] = useState<DictationTerm[] | undefined>(undefined)
  const [silenceSeconds, setSilenceSeconds] = useState<StopAfterSilenceSeconds>(
    DEFAULT_STOP_AFTER_SILENCE_SECONDS
  )
  // Only a host setup read sets this; while false, the host's start refusal decides (older hosts, first tap before the read).
  const dictationNeedsSetupRef = useRef(false)

  const dictationSettingsReadRef = useRef(0)
  const preparing = useRef(false)
  const readSetup = useCallback(async () => {
    const read = ++dictationSettingsReadRef.current
    if (!client || connState !== 'connected') {
      return false
    }
    try {
      const setup = await fetchDictationSetup(client, worktreeId)
      if (read === dictationSettingsReadRef.current) {
        setDictationMode(setup.dictationMode)
        setRemoveFillerWords(setup.removeFillerWords !== false)
        const terms = setup.dictationTerms
        setDictationTerms((prev) =>
          prev &&
          terms &&
          prev.length === terms.length &&
          prev.every(
            (v, i) =>
              v.term === terms[i].term && v.heardAs === terms[i].heardAs && v.hint === terms[i].hint
          )
            ? prev
            : terms
        )
        setSilenceSeconds(stopAfterSilenceSeconds(setup))
        setDictationEnabled(!dictationMicHidden(setup))
        dictationNeedsSetupRef.current = dictationNeedsSetup(setup)
        // Refresh the mic gate until the selected import or download finishes.
        const polling = preparingModel(setup)
        preparing.current = Boolean(polling)
        return polling
      }
    } catch {
      // Keep the last settings when an older host cannot report them.
    }
    return undefined
  }, [client, connState, setDictationEnabled, setDictationMode, worktreeId])

  const closeDictationSetup = useCallback(
    (latest?: MobileSpeechSetup) => {
      // The sheet can finish setup while the session poll is paused.
      if (latest) {
        preparing.current = Boolean(preparingModel(latest))
      }
      setShowDictationSetup(false)
      dictationNeedsSetupRef.current = latest ? dictationNeedsSetup(latest) : preparing.current
    },
    [setShowDictationSetup]
  )

  useEffect(() => {
    // The setup sheet runs its own poller.
    if (!inFront || showDictationSetup) {
      return
    }
    let failures = 0
    const poller = new DictationSetupPollController(async () => {
      const polling = await readSetup()
      failures = polling === undefined ? failures + 1 : 0
      return failures >= 3 ? false : polling
    }, 1_500)
    poller.setPolling(preparing.current)
    poller.setVisible(true)
    const foreground = (active: boolean) => {
      if (active) {
        void phoneDictation.refresh()
      }
      poller.setForeground(active)
    }
    foreground(AppState.currentState === null || AppState.currentState === 'active')
    const subscription = AppState.addEventListener('change', (state) =>
      foreground(state === 'active')
    )
    return () => {
      // Late replies from a retired connection or focus must not rebind the mic.
      dictationSettingsReadRef.current += 1
      poller.dispose()
      subscription.remove()
    }
  }, [inFront, phoneDictation.refresh, readSetup, showDictationSetup])

  return {
    phoneDictation,
    removeFillerWords,
    dictationTerms,
    silenceSeconds,
    dictationNeedsSetupRef,
    closeDictationSetup
  }
}

function preparingModel(setup: MobileSpeechSetup) {
  return (
    setup.enabled !== false &&
    modelPolling(setup.models.filter((m) => m.id === setup.selectedModelId))
  )
}
