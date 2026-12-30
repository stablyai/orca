import { useContext } from 'react'
import { MobileDictationHostContext } from '../../../../dictation/mobile-dictation-host-context'
import { MobileDictationLiveContext } from '../../../../dictation/mobile-dictation-live-context'
import type { MobileNativeChatMicProps } from '../../composer/dictation/MobileNativeChatComposerMic'
import type { AskDictation } from './MobileNativeChatAskOtherInput'
import {
  captureMobileNativeChatAskAnswer,
  type TerminalAskWait
} from './mobile-native-chat-prompt-drafts'

/** The chat's one dictation for its question card's typed answer; none while it serves another field. */
export function useMobileNativeChatAskDictation(
  draftKey: string | undefined,
  mic: MobileNativeChatMicProps,
  wait: TerminalAskWait | null
): AskDictation | null {
  const target = useContext(MobileDictationHostContext)?.owner?.target
  const failed = useContext(MobileDictationLiveContext)?.failureReason != null
  if (draftKey === undefined || !mic.onMicPress) {
    return null
  }
  const scopePrefix = `native-chat-ask:${draftKey}`
  const underway = mic.micActive || mic.micStarting || mic.micProcessing || failed
  const activeQuestionKey =
    underway && target?.field === 'chat' && target.scope.startsWith(`${scopePrefix}:`)
      ? target.scope.slice(scopePrefix.length + 1)
      : null
  if (underway && activeQuestionKey === null) {
    return null
  }
  return {
    mic,
    scopePrefix,
    activeQuestionKey,
    captureAway: (question, anchor, typed) =>
      captureMobileNativeChatAskAnswer(draftKey, question, anchor, typed, wait)
  }
}
