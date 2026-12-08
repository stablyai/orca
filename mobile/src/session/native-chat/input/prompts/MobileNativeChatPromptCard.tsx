import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Animated, Easing, Platform, View, type LayoutChangeEvent } from 'react-native'
import { SHEET_CURVE, CONTENT_RESIZE_MS } from '../../../../components/motion/sheet-motion-values'
import { useReducedMotionEnabled } from '../../../../platform/accessibility/use-reduced-motion'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import type {
  AskAnswerSelection,
  NativeChatAnswerSendHooks,
  NativeChatAnswerSource
} from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-answer'
import type { AskPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import { MobileNativeChatAsk } from './MobileNativeChatAsk'
import { MobileNativeChatPermission } from './MobileNativeChatPermission'
import type { MobileChatPermission } from './mobile-native-chat-permission'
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
import {
  useMobileNativeChatLowerGeometry,
  useMobileNativeChatLowerRegion
} from '../../lower-region/mobile-native-chat-lower-region-context'

// Keep dismissal in the controller across chat/terminal toggles; the shared resolver already chose the terminal card.
export function MobileNativeChatPromptCard({
  ask,
  askPending,
  askSendSource,
  answering = false,
  askKey,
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
  ask?: AskPrompt | null
  askSendSource?: NativeChatAnswerSource
  askPending?: boolean
  // The keyboard is up for this card's reply, so it may take the whole conversation area.
  answering?: boolean
  askKey?: string | null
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
  const card =
    ask && requiresTerminal ? (
      <MobileNativeChatTerminalAsk prompt={ask} onAnswerInTerminal={onAnswerInTerminal} />
    ) : ask ? (
      <MobileNativeChatAsk
        key={askKey ?? 'ask'}
        prompt={ask}
        answerPending={askPending}
        answerSendSource={askSendSource}
        onAnswer={async (selections, hooks) => {
          const accepted = (await onAnswerAsk?.(ask, selections, hooks)) ?? false
          if (accepted && !ask.replyAsMessage) {
            onDismissAsk?.()
          }
          return accepted
        }}
        onCancel={async () => {
          // The agent is not waiting on this card, and Escape would interrupt its turn.
          const accepted = ask.replyAsMessage ? true : ((await onCancelAsk?.()) ?? false)
          if (accepted) {
            onDismissAsk?.()
          }
          return accepted
        }}
        // The agent isn't waiting on an async question, so Not now skips it rather than folding.
        onCollapse={ask.replyAsMessage ? undefined : onCollapseAsk}
        autoFocus={!collapsedPrompt}
        notice={notice}
      />
    ) : permission ? (
      <MobileNativeChatPermission
        // Re-aimed options stay one occurrence, so an in-flight answer keeps its card locked.
        key={JSON.stringify({ ...permission, options: undefined })}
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
    <PromptCardSlot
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
    </PromptCardSlot>
  )
}

function PromptCardSlot({
  collapsed,
  answering,
  arriving,
  onLayout,
  children
}: {
  collapsed: boolean
  answering: boolean
  arriving: boolean
  onLayout: (event: LayoutChangeEvent) => void
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const lower = useMobileNativeChatLowerRegion()
  const { allocationHeight } = useMobileNativeChatLowerGeometry()
  return (
    <View
      style={
        collapsed
          ? styles.collapsed
          : [
              styles.shown,
              answering && styles.answering,
              lower && { maxHeight: (allocationHeight ?? 0) * (answering ? 1 : 0.6) },
              arriving && styles.arriving
            ]
      }
      onLayout={(event) => {
        if (!lower || allocationHeight !== null) {
          onLayout(event)
        }
      }}
    >
      {children}
    </View>
  )
}

const ARRIVAL_EASING = Easing.bezier(...SHEET_CURVE)
const REDUCED_ARRIVAL_MS = 200

// A card that appears rises out of the composer's edge, so the ask reads as coming from below.
function usePromptCardArrival(arrivalKey: string | null) {
  const shown = arrivalKey !== null
  const reducedMotion = useReducedMotionEnabled() === true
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
  collapsed: { display: 'none' },
  // Clips the rising card to its own slot so it never draws over the composer.
  arriving: { overflow: 'hidden' },
  // Passes the slot's height cap through to the card, so a tall card still scrolls inside it.
  arrivalLayer: { flexShrink: 1, minHeight: 0 },
  // Leave the conversation visible above the question, as desktop caps its card.
  shown: { flexShrink: 1, minHeight: 0, maxHeight: '60%' },
  answering: { maxHeight: '100%' }
}))
