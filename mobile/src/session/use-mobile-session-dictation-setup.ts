import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { DictationSetupPollController } from '../dictation/dictation-setup-poll-controller'
import { usePhoneDictationReady } from '../dictation/recording/use-phone-dictation-ready'
import {
  DictationHostUpdateError,
  dictationMicHidden,
  dictationNeedsSetup,
  fetchDictationSetup,
  modelPolling,
  type MobileSpeechSetup
} from '../dictation/mobile-dictation-setup'
import type { MobileScreenDictationScope } from './mobile-screen-dictation-scope'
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
    MobileScreenDictationScope,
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
  const [hostMicHidden, setHostMicHidden] = useState(false)
  useEffect(() => {
    setDictationEnabled(phoneDictation.phoneKeepsMic || !hostMicHidden)
  }, [hostMicHidden, phoneDictation.phoneKeepsMic, setDictationEnabled])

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

  useEffect(() => {
    dictationNeedsSetupRef.current = false
  }, [client])

  const dictationSettingsReadRef = useRef(0)
  const refreshingClient = useRef<typeof client>(null)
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
        setAutoSendDelayMs(mobileDictationAutoSendDelayMs(setup))
        setHostMicHidden(dictationMicHidden(setup))
        dictationNeedsSetupRef.current = dictationNeedsSetup(setup)
        // Refresh the mic gate until the selected import or download finishes.
        const polling = preparingModel(setup)
        refreshingClient.current = polling ? client : null
        return polling
      }
    } catch (error) {
      // Keep the last settings when a host cannot report them, but never a send that may be stale.
      if (read === dictationSettingsReadRef.current) {
        setAutoSendDelayMs(null)
      }
      if (error instanceof DictationHostUpdateError) {
        return false
      }
    }
    return undefined
  }, [client, connState, setDictationMode, worktreeId])

  // A countdown sends on its own, so each one reads the switch afresh instead of trusting the last read.
  const readAutoSendDelayMs = useCallback(async (): Promise<number | null> => {
    if (!client || connState !== 'connected') {
      return null
    }
    try {
      return mobileDictationAutoSendDelayMs(await fetchDictationSetup(client, worktreeId))
    } catch {
      return null
    }
  }, [client, connState, worktreeId])

  // The drawer's last answer can be stale. Let the host judge taps until the next read.
  const closeDictationSetup = useCallback(() => {
    refreshingClient.current = client
    dictationNeedsSetupRef.current = false
    setShowDictationSetup(false)
  }, [client, setShowDictationSetup])

  useEffect(() => {
    // The setup sheet runs its own poller.
    if (!inFront || showDictationSetup) {
      return
    }
    let failures = 0
    const poller = new DictationSetupPollController(async () => {
      const polling = await readSetup()
      if (polling === undefined) {
        return ++failures < 3 && !!client && refreshingClient.current === client
      }
      failures = 0
      return polling
    }, 1_500)
    poller.setVisible(true)
    const foreground = (active: boolean) => {
      if (active) {
        failures = 0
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
  }, [client, inFront, phoneDictation.refresh, readSetup, showDictationSetup])

  return {
    phoneDictation,
    removeFillerWords,
    dictationTerms,
    silenceSeconds,
    autoSendDelayMs,
    readAutoSendDelayMs,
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
