import { useCallback, useLayoutEffect, useState, type RefObject } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useTranslate } from '@/i18n/use-translate'
import { registerNativeAudioTarget } from '../../../dictation/native-audio-target'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { dispatchDictationControl } from '../../../dictation/dictation-control-events'

export function useNativeChatDictation(
  textareaRef: RefObject<{ focus: () => void } | null>,
  disabled: boolean,
  root?: RefObject<HTMLElement | null>,
  transport?: NativeChatStructuredComposerTransport
): {
  dictationDisabled: boolean
  isDictating: boolean
  isDictationHoldMode: boolean
  toggleDictation: () => void
  startHoldDictation: () => void
  stopHoldDictation: () => void
} {
  const [dictationPressed, setDictationPressed] = useState(false)
  const t = useTranslate()
  const dictationState = useAppStoreKey('dictationState')
  const voiceSettings = useAppStoreKey('settings', (settings) => settings?.voice)
  const audioModel =
    voiceSettings?.enabled &&
    voiceSettings.preferNativeAudio &&
    !disabled &&
    transport?.runtime === 'local' &&
    !transport.sessionPending &&
    !transport.pendingCreationId &&
    !transport.sendBlockedReason &&
    !transport.sendOut
      ? transport.audioModel
      : undefined
  const nativeAudioEnabled = Boolean(audioModel)
  const sessionId = transport?.sessionId
  const sendRecording = useLatestHandler(async (audioDataUrl: string) => {
    if (!audioModel || !transport) {
      return
    }
    const reveal = transport.captureAdmittedReveal?.()
    const sent = await transport.send('', [], { audioDataUrl })
    if (sent) {
      transport.onSubmitted?.()
      reveal?.()
    } else {
      transport.onError(t('components.native-chat.queuedMessages.couldNotSend', "Couldn't send"))
    }
  })
  useLayoutEffect(() => {
    if (root?.current && nativeAudioEnabled && sessionId) {
      return registerNativeAudioTarget(root.current, sendRecording)
    }
    return undefined
  }, [root, nativeAudioEnabled, sessionId, sendRecording])
  const isDictating =
    dictationPressed ||
    dictationState === 'starting' ||
    dictationState === 'listening' ||
    dictationState === 'stopping'
  const dictationDisabled = !isDictating && (disabled || voiceSettings?.enabled !== true)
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
    isDictating: dictation.isDictating,
    isDictationHoldMode: dictation.isDictationHoldMode,
    onDictationToggle: dictation.toggleDictation,
    onDictationHoldStart: dictation.startHoldDictation,
    onDictationHoldEnd: dictation.stopHoldDictation
  }
}
