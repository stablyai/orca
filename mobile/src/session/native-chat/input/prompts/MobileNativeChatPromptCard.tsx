import { useLayoutEffect, useRef, useState } from 'react'
import { Animated, Easing, Platform, type LayoutChangeEvent } from 'react-native'
import { SHEET_CURVE, CONTENT_RESIZE_MS } from '../../../../components/motion/sheet-motion-values'
import { useReduceMotion } from '../../../../platform/accessibility/use-reduced-motion'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import type {
  AskAnswerSelection,
  NativeChatAnswerSendHooks,
  NativeChatAnswerSource
} from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-answer'
import type { AskPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import { nativeChatAskDismissKey } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-dismiss-key'
import { MobileNativeChatAsk } from './MobileNativeChatAsk'
import { MobileNativeChatPermission } from './MobileNativeChatPermission'
import { mobileChatPermissionKey, type MobileChatPermission } from './mobile-native-chat-permission'
import {
  type TerminalAskWait,
  dropMobileNativeChatPromptDraft,
  mobileNativeChatAskDrafts,
  mobileNativeChatPromptDraftKey,
  useMobileNativeChatAskCardOccurrence
} from './mobile-native-chat-prompt-drafts'
import { MobileNativeChatQuestion } from './MobileNativeChatQuestion'
import { MobileNativeChatTerminalAsk } from './MobileNativeChatTerminalAsk'
import type { MobileNativeChatCollapsedPrompt } from './MobileNativeChatPromptStrip'
import {
  MobileNativeChatPromptCardHeaderContext,
  type MobileNativeChatPromptCardHeader
} from './MobileNativeChatPromptCardTitle'
import { mobileChatQuestionKey, type MobileChatQuestion } from './mobile-native-chat-question'
import type { MobileNativeChatAskAttachTo } from './use-mobile-native-chat-ask-attachments'
import { activeMobileNativeChatPrompt } from './use-mobile-prompt-typing-deferral'
import { MobileNativeChatPromptCardSlot } from './MobileNativeChatPromptCardSlot'

// Keep dismissal in the controller across chat/terminal toggles; the shared resolver already chose the terminal card.
export function MobileNativeChatPromptCard({
  sendSurfaceId,
  sessionId = null,
  ask,
  askPending,
  askSendSource,
  answering = false,
  askKey,
  askWait,
  onDismissAsk,
  onAnswerAsk,
  requiresTerminal = false,
  onAnswerInTerminal,
  onCancelAsk,
  onCancelPrompt,
  onCollapseAsk,
  onCollapsePrompt,
  collapsedPrompt,
  permission,
  onRespondPermission,
  question,
  onAnswerQuestion,
  questionAttachTo,
  notice,
  asker,
  queue
}: {
  /** The chat's host, workspace and tab. */
  sendSurfaceId?: string
  sessionId?: string | null
  ask?: AskPrompt | null
  askSendSource?: NativeChatAnswerSource
  askPending?: boolean
  // The keyboard is up for this card's reply, so it may take the whole conversation area.
  answering?: boolean
  askKey?: string | null
  /** Identifies a repeated question without treating a relay replay as a new wait. */
  askWait?: TerminalAskWait | null
  onDismissAsk?: () => void
  onAnswerAsk?: (
    prompt: AskPrompt,
    selections: AskAnswerSelection[],
    hooks?: NativeChatAnswerSendHooks
  ) => Promise<boolean>
  requiresTerminal?: boolean
  onAnswerInTerminal?: () => void
  onCancelAsk?: () => Promise<boolean>
  onCancelPrompt?: (prompt?: NonNullable<MobileChatPermission['prompt']>) => Promise<boolean>
  onCollapseAsk?: () => void
  onCollapsePrompt?: () => void
  collapsedPrompt?: MobileNativeChatCollapsedPrompt | null
  permission?: MobileChatPermission | null
  onRespondPermission?: (send: string, words?: string) => Promise<boolean>
  question?: MobileChatQuestion | null
  onAnswerQuestion?: (text: string, prompt?: MobileChatQuestion['prompt']) => Promise<boolean>
  questionAttachTo?: Omit<MobileNativeChatAskAttachTo, 'scope'> | null
  /** Why the last answer didn't go, shown on the card that sent it. */
  notice?: string | null
} & MobileNativeChatPromptCardHeader): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const askDraftKey =
    ask && sendSurfaceId
      ? mobileNativeChatPromptDraftKey(sendSurfaceId, sessionId, nativeChatAskDismissKey(ask))
      : undefined
  const askOccurrence = useMobileNativeChatAskCardOccurrence(askDraftKey, askWait ?? null)
  const card =
    ask && requiresTerminal ? (
      <MobileNativeChatTerminalAsk prompt={ask} onAnswerInTerminal={onAnswerInTerminal} />
    ) : ask ? (
      <MobileNativeChatAsk
        // Two chats can ask the same thing: each card keeps its own answer.
        key={`${sendSurfaceId}\0${askKey ?? 'ask'}\0${askOccurrence}`}
        prompt={ask}
        questionKeys={ask.questions.map((_, index) => String(index))}
        drafts={mobileNativeChatAskDrafts(askDraftKey, askWait)}
        answerPending={askPending}
        answerSendSource={askSendSource}
        onAnswer={async (selections, hooks) => {
          const accepted = (await onAnswerAsk?.(ask, selections, hooks)) ?? false
          if (accepted) {
            dropMobileNativeChatPromptDraft(askDraftKey)
            if (!ask.replyAsMessage) {
              onDismissAsk?.()
            }
          }
          return accepted
        }}
        onCancel={async () => {
          // The agent is not waiting on this card, and Escape would interrupt its turn.
          const accepted = ask.replyAsMessage ? true : ((await onCancelAsk?.()) ?? false)
          if (accepted) {
            dropMobileNativeChatPromptDraft(askDraftKey)
            onDismissAsk?.()
          }
          return accepted
        }}
        onCollapse={onCollapseAsk}
        autoFocus={!collapsedPrompt}
        notice={notice}
      />
    ) : permission ? (
      <MobileNativeChatPermission
        // One card per occurrence, so an in-flight answer keeps its card locked.
        key={mobileChatPermissionKey(permission)}
        permission={permission}
        onRespond={async (send, words) => (await onRespondPermission?.(send, words)) ?? false}
        onCancel={onCancelPrompt}
        onCollapse={onCollapsePrompt}
        onAnswerInTerminal={onAnswerInTerminal}
        notice={notice}
      />
    ) : question ? (
      <MobileNativeChatQuestion
        key={mobileChatQuestionKey(question)}
        question={question}
        onAnswer={async (text, prompt) => (await onAnswerQuestion?.(text, prompt)) ?? false}
        attachTo={questionAttachTo}
        onCancel={onCancelPrompt}
        onCollapse={onCollapsePrompt}
        autoFocus={!collapsedPrompt}
        notice={notice}
      />
    ) : null
  const arrivalKey =
    card !== null && !collapsedPrompt
      ? (activeMobileNativeChatPrompt({ ask, askKey, permission, question })?.id ?? null)
      : null
  const arrival = usePromptCardArrival(arrivalKey)
  // Hide without remounting so a collapsed prompt keeps partial selections; the view draws its strip.
  return (
    <MobileNativeChatPromptCardSlot
      collapsed={Boolean(collapsedPrompt)}
      answering={answering}
      arriving={arrival.arriving}
      onLayout={arrival.onLayout}
    >
      <Animated.View
        pointerEvents={arrival.arriving ? 'none' : 'auto'}
        style={[styles.arrivalLayer, arrival.style]}
      >
        <MobileNativeChatPromptCardHeaderContext value={asker || queue ? { asker, queue } : null}>
          {card}
        </MobileNativeChatPromptCardHeaderContext>
      </Animated.View>
    </MobileNativeChatPromptCardSlot>
  )
}

const ARRIVAL_EASING = Easing.bezier(...SHEET_CURVE)
const REDUCED_ARRIVAL_MS = 200

// A card that appears rises out of the composer's edge, so the ask reads as coming from below.
function usePromptCardArrival(arrivalKey: string | null) {
  const shown = arrivalKey !== null
  const reducedMotion = useReduceMotion()
  const [progress] = useState(() => new Animated.Value(shown ? 0 : 1))
  const [prevKey, setPrevKey] = useState(arrivalKey)
  // Snapshot animation mode on show so a late reduced-motion query resolution never restarts a settled card.
  const [mode, setMode] = useState<'idle' | 'fade' | 'slide'>(() =>
    shown ? (reducedMotion ? 'fade' : 'slide') : 'idle'
  )
  // Synchronous reset on key change keeps frame 1 at pointerEvents="none" and avoids Commit-1 onLayout races.
  const [travel, setTravel] = useState<number | null>(() =>
    shown ? (reducedMotion ? 1 : null) : 0
  )
  const generationRef = useRef(0)
  const lastHeightRef = useRef(0)
  const prevEffectKeyRef = useRef<string | null>(null)
  const fallbackRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  let activeMode = mode
  let activeTravel = shown ? travel : 0
  if (arrivalKey !== prevKey) {
    activeMode = shown ? (reducedMotion ? 'fade' : 'slide') : 'idle'
    activeTravel = activeMode === 'fade' ? 1 : activeMode === 'slide' ? null : 0
    setPrevKey(arrivalKey)
    setMode(activeMode)
    setTravel(activeTravel)
  }
  useLayoutEffect(() => {
    const wasShown = prevEffectKeyRef.current !== null
    prevEffectKeyRef.current = arrivalKey
    clearTimeout(fallbackRef.current)
    generationRef.current += 1
    const generation = generationRef.current
    if (arrivalKey === null) {
      lastHeightRef.current = 0
      return
    }
    const startTiming = (duration: number) => {
      Animated.timing(progress, {
        toValue: 1,
        duration,
        easing: ARRIVAL_EASING,
        useNativeDriver: Platform.OS !== 'web'
      }).start(() => {
        if (generationRef.current === generation) {
          setTravel(0)
        }
      })
    }
    progress.setValue(0)
    if (activeMode === 'fade') {
      startTiming(REDUCED_ARRIVAL_MS)
    } else if (wasShown && lastHeightRef.current > 0) {
      // Back-to-back replacement may keep the same height (skipping onLayout); slide immediately.
      setTravel(lastHeightRef.current)
      startTiming(CONTENT_RESIZE_MS)
    } else {
      // Release if ResizeObserver skips onLayout after a rapid collapse/expand toggle.
      fallbackRef.current = setTimeout(() => {
        if (generationRef.current === generation) {
          progress.setValue(1)
          setTravel(0)
        }
      }, CONTENT_RESIZE_MS)
    }
    return () => {
      clearTimeout(fallbackRef.current)
      generationRef.current += 1
      progress.stopAnimation()
    }
  }, [arrivalKey, activeMode, progress])
  const onLayout = (event: LayoutChangeEvent) => {
    const height = event.nativeEvent.layout.height
    if (height > 0) {
      lastHeightRef.current = height
    }
    if (!shown || activeMode !== 'slide' || activeTravel !== null || height <= 0) {
      return
    }
    clearTimeout(fallbackRef.current)
    const generation = generationRef.current
    setTravel(height)
    Animated.timing(progress, {
      toValue: 1,
      duration: CONTENT_RESIZE_MS,
      easing: ARRIVAL_EASING,
      useNativeDriver: Platform.OS !== 'web'
    }).start(() => {
      if (generationRef.current === generation) {
        setTravel(0)
      }
    })
  }
  const style =
    activeTravel === null
      ? { opacity: 0 }
      : activeMode === 'fade'
        ? { opacity: progress }
        : {
            transform: [
              {
                translateY: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [activeTravel, 0]
                })
              }
            ]
          }
  return { arriving: activeTravel !== 0, onLayout, style }
}

const stylesSheet = themedStyleSheet(() => ({
  // Passes the slot's height cap through to the card, so a tall card still scrolls inside it.
  arrivalLayer: { flexShrink: 1, minHeight: 0 }
}))
