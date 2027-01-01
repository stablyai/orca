import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { DictationSetupPollController } from '../dictation/dictation-setup-poll-controller'
import { useLastDictationMic } from '../dictation/last-dictation-mic'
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

// The computer's dictation settings as this session reads them: mic shown, mode, filler switch, and whether setup is needed first.
export function useMobileSessionDictationSetup(
  scope: Pick<
    MobileScreenDictationScope,
    | 'hostId'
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
  const { hostId, client, connState, worktreeId, setShowDictationSetup, setDictationMode } = scope
  const { setDictationEnabled, showDictationSetup } = scope
  // The phone's own recognizer needs no computer setup, and chat inserts its words on the phone.
  const phoneDictation = usePhoneDictationReady()
  // What this computer said, null when it answered without saying (an older one): the mic shows then.
  const [hostMic, setHostMic] = useState<{ hostId: string; shown: boolean | null } | null>(null)
  const { lastShown, rememberShown } = useLastDictationMic(hostId)
  const hostMicShown = hostMic?.hostId === hostId ? hostMic.shown : undefined
  const micShown = phoneDictation.phoneKeepsMic || hostMicShown
  // Before paint, so a mic this computer keeps off never shows for a frame.
  useLayoutEffect(() => {
    setDictationEnabled(micShown ?? lastShown ?? micShown === null)
  }, [lastShown, micShown, setDictationEnabled])
  // Only as this screen's own answer changes: a covered screen's older one must not overwrite a newer.
  useEffect(() => {
    if (typeof micShown === 'boolean') {
      rememberShown(micShown)
    }
  }, [micShown, rememberShown])

  // The host's filler switch and this worktree's terms, kept from its last setup read; fillers on until one says otherwise.
  const [removeFillerWords, setRemoveFillerWords] = useState(true)
  const [dictationTerms, setDictationTerms] = useState<DictationTerm[] | undefined>(undefined)
  const [silenceSeconds, setSilenceSeconds] = useState<StopAfterSilenceSeconds>(
    DEFAULT_STOP_AFTER_SILENCE_SECONDS
  )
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
        setHostMic({ hostId, shown: !dictationMicHidden(setup) })
        dictationNeedsSetupRef.current = dictationNeedsSetup(setup)
        // Refresh the mic gate until the selected import or download finishes.
        const polling = preparingModel(setup)
        refreshingClient.current = polling ? client : null
        return polling
      }
    } catch (error) {
      if (read === dictationSettingsReadRef.current) {
        setHostMic((said) => (said?.hostId === hostId ? said : { hostId, shown: null }))
      }
      if (error instanceof DictationHostUpdateError) {
        return false
      }
    }
    return undefined
  }, [client, connState, hostId, setDictationMode, worktreeId])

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
