import { useContext, useEffect, useId, useLayoutEffect, useRef } from 'react'
import { insertDictationText } from '../../../../dictation/mobile-dictation-text-insertion'
import { MobileNativeChatComposerMic } from '../../composer/dictation/MobileNativeChatComposerMic'
import {
  blurMobileNativeChatTextDestination,
  focusMobileNativeChatTextDestination,
  MOBILE_NATIVE_CHAT_ASK_SCOPE_PREFIX,
  registerMobileNativeChatTextDestination
} from '../../composer/drafts/mobile-native-chat-text-destinations'
import { MobileQueuedMessageComposerContext } from '../queued-messages/mobile-queued-message-composer-context'

// The session's dictation, as the composer's: it lands in the typed answer of the step shown when it started.
export function useMobileNativeChatAskMic(answer: {
  index: number
  /** Each question's identity, so a transcript follows its question when the list changes. */
  questionKeys: readonly string[] | undefined
  otherText: readonly string[]
  setOther: (qi: number, value: string) => void
  disabled: boolean
}): { onFocus: () => void; trailing: React.JSX.Element | undefined } {
  const mic = useContext(MobileQueuedMessageComposerContext)
  const scope = `${MOBILE_NATIVE_CHAT_ASK_SCOPE_PREFIX}${useId()}`
  const answerRef = useRef(answer)
  useLayoutEffect(() => {
    answerRef.current = answer
  })
  useEffect(() => {
    const unregister = registerMobileNativeChatTextDestination(scope, () => {
      const started = answerRef.current
      const key = started.questionKeys?.[started.index]
      return {
        scope,
        anchor: null,
        insert: (text) => {
          const { questionKeys, otherText, setOther } = answerRef.current
          const qi = key === undefined ? started.index : (questionKeys?.indexOf(key) ?? -1)
          // Its question was answered elsewhere and left the card.
          if (qi === -1) {
            return false
          }
          setOther(qi, insertDictationText(otherText[qi] ?? '', text, null).text)
        }
      }
    })
    return () => {
      unregister()
      blurMobileNativeChatTextDestination(scope)
    }
  }, [scope])
  return {
    onFocus: () => focusMobileNativeChatTextDestination(scope),
    trailing: mic?.onMicPress ? (
      <MobileNativeChatComposerMic
        onMicPress={mic.onMicPress}
        micActive={mic.micActive}
        micStarting={mic.micStarting}
        micProcessing={mic.micProcessing}
        dictationMode={mic.dictationMode}
        onMicPressIn={mic.onMicPressIn}
        onMicPressOut={mic.onMicPressOut}
        targetScope={scope}
        disabled={answer.disabled}
      />
    ) : undefined
  }
}
