import { useCallback, useState, type RefObject } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { SpeechModelState, VoiceSettings } from '../../../../../../shared/speech/speech-types'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { dispatchDictationControl } from '../../../dictation/dictation-control-events'
import type { NativeChatDictationDisabledReason } from '../controls/NativeChatDictationButton'

function selectVoiceSettings(settings: GlobalSettings | null): VoiceSettings | null | undefined {
  return settings ? (settings.voice ?? null) : undefined
}

function selectHasReadySpeechModel(states: readonly SpeechModelState[]): boolean | null {
  return states.length === 0 ? null : states.some((state) => state.status === 'ready')
}

export function resolveNativeChatDictationDisabledReason({
  composerDisabled,
  isDictating,
  voiceSettings,
  hasReadyModel,
  isWebClient,
  canCaptureMicrophone
}: {
  composerDisabled: boolean
  isDictating: boolean
  voiceSettings: Pick<VoiceSettings, 'enabled' | 'sttModel'> | null | undefined
  hasReadyModel: boolean | null
  isWebClient: boolean
  canCaptureMicrophone: boolean
}): NativeChatDictationDisabledReason | null {
  if (
    isDictating ||
    composerDisabled ||
    voiceSettings === undefined ||
    voiceSettings?.enabled === true
  ) {
    return null
  }
  if (isWebClient) {
    if (!canCaptureMicrophone) {
      return 'browser-mic-unavailable'
    }
    return voiceSettings?.sttModel ? 'host-disabled' : 'host-no-model'
  }
  const hasModel = hasReadyModel !== null ? hasReadyModel : Boolean(voiceSettings?.sttModel)
  return hasModel ? 'disabled' : 'no-model'
}

export function useNativeChatDictation(
  textareaRef: RefObject<{ focus: () => void } | null>,
  disabled: boolean
): {
  dictationDisabled: boolean
  dictationDisabledReason: NativeChatDictationDisabledReason | null
  isDictating: boolean
  isDictationHoldMode: boolean
  toggleDictation: () => void
  startHoldDictation: () => void
  stopHoldDictation: () => void
} {
  const [dictationPressed, setDictationPressed] = useState(false)
  const dictationState = useAppStoreKey('dictationState')
  const voiceSettings = useAppStoreKey('settings', selectVoiceSettings)
  const isDictating =
    dictationPressed ||
    dictationState === 'starting' ||
    dictationState === 'listening' ||
    dictationState === 'stopping'
  const dictationDisabled = !isDictating && (disabled || voiceSettings?.enabled !== true)
  const isWebClient = isPairedWebClientWindow()
  const canCaptureMicrophone = Boolean(globalThis.navigator?.mediaDevices?.getUserMedia)
  const checkLocalModelStates =
    !isDictating &&
    !disabled &&
    !isWebClient &&
    voiceSettings !== undefined &&
    voiceSettings?.enabled !== true
  const hasReadyModel = useAppStoreKeyWhen(
    checkLocalModelStates,
    'modelStates',
    selectHasReadySpeechModel,
    null
  )
  const dictationDisabledReason = resolveNativeChatDictationDisabledReason({
    composerDisabled: disabled,
    isDictating,
    voiceSettings,
    hasReadyModel,
    isWebClient,
    canCaptureMicrophone
  })
  const focusForDictation = useCallback(() => textareaRef.current?.focus(), [textareaRef])
  const toggleDictation = useCallback(() => {
    if (isDictating) {
      dispatchDictationControl('stop')
    } else if (!dictationDisabled) {
      focusForDictation()
      dispatchDictationControl('toggle')
    }
  }, [dictationDisabled, focusForDictation, isDictating])
  const startHoldDictation = useCallback(() => {
    if (disabled || dictationDisabled || isDictating) {
      return
    }
    setDictationPressed(true)
    focusForDictation()
    dispatchDictationControl('start')
  }, [disabled, dictationDisabled, focusForDictation, isDictating])
  const stopHoldDictation = useCallback(() => {
    setDictationPressed(false)
    dispatchDictationControl('stop')
  }, [])
  return {
    dictationDisabled,
    dictationDisabledReason,
    isDictating,
    isDictationHoldMode: voiceSettings?.dictationMode === 'hold',
    toggleDictation,
    startHoldDictation,
    stopHoldDictation
  }
}

export function nativeChatDictationFieldProps(
  dictation: ReturnType<typeof useNativeChatDictation>
) {
  return {
    dictationDisabled: dictation.dictationDisabled,
    dictationDisabledReason: dictation.dictationDisabledReason,
    isDictating: dictation.isDictating,
    isDictationHoldMode: dictation.isDictationHoldMode,
    onDictationToggle: dictation.toggleDictation,
    onDictationHoldStart: dictation.startHoldDictation,
    onDictationHoldEnd: dictation.stopHoldDictation
  }
}
