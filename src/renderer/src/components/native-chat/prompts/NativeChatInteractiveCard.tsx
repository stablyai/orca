import { nativeChatAskDismissKey } from '../../../../../shared/native-chat/input/questions/native-chat-ask-dismiss-key'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { isRuntimeRequestUnsent } from '@/runtime/rpc/calls/runtime-rpc-result'
import { agentSessionWriteNoticeText } from '@/lib/agent-session/failure-text/agent-session-write-notice-text'
import type { InteractivePromptCard } from '../../../../../shared/native-chat/input/native-chat-interactive-prompt'
import { NativeChatQuestionCard } from './NativeChatQuestionCard'
import { NativeChatTerminalQuestionCard } from './NativeChatTerminalQuestionCard'
import { NativeChatApprovalCard } from './NativeChatApprovalCard'
import type { NativeChatInteractiveSend } from '../session/terminal/send/use-native-chat-interactive-send'

function sayUndelivered(delivered: false | 'unknown'): void {
  if (delivered === 'unknown') {
    toast.warning(agentSessionWriteNoticeText(['outcomeUnknown']))
  } else {
    toast.error(agentSessionWriteNoticeText(['notDoneAnswer']))
  }
}

/** Dismiss only after acknowledged delivery; unmount cancels scheduled writes and ignores late results, but cannot recall issued writes. */
export function NativeChatInteractiveCard({
  card,
  send,
  onDismiss,
  onCollapse,
  requiresTerminal = false,
  onAnswerInTerminal,
  shouldFocus = false,
  answerInputRef
}: {
  card: NonNullable<InteractivePromptCard>
  send: NativeChatInteractiveSend
  /** Hide this occurrence after its answer write was acknowledged. */
  onDismiss: () => void
  /** Fold this occurrence to a strip above the composer, writing nothing. */
  onCollapse?: () => void
  requiresTerminal?: boolean
  onAnswerInTerminal?: () => void
  /** Take focus when the card takes the input region from the composer. */
  shouldFocus?: boolean
  /** Paste target while the prompt card replaces the composer. */
  answerInputRef?: React.RefObject<HTMLTextAreaElement | null>
}): React.JSX.Element {
  const { sendAnswer, sendChoice, cancelPending, cancelAsk } = send
  // Keep paced multi-step answers visible until delivery settles; block duplicate submissions meanwhile.
  const submittingRef = useRef(false)
  const [submitting, setSubmitting] = useState(false)
  const activeRef = useRef(true)
  const attemptRef = useRef(0)
  const cancellingRef = useRef(false)
  const [cancelling, setCancelling] = useState(false)
  const settle = useCallback((): void => {
    submittingRef.current = false
    setSubmitting(false)
    cancellingRef.current = false
    setCancelling(false)
  }, [])
  // Retire callbacks during commit; an already-issued write may still settle later.
  useLayoutEffect(() => {
    activeRef.current = true
    return () => {
      activeRef.current = false
      attemptRef.current += 1
      cancelPending()
    }
  }, [cancelPending])

  if (card.kind === 'question') {
    if (requiresTerminal) {
      return (
        <NativeChatTerminalQuestionCard
          prompt={card.prompt}
          onAnswerInTerminal={onAnswerInTerminal}
        />
      )
    }
    const askKey = nativeChatAskDismissKey(card.prompt) ?? undefined
    return (
      <NativeChatQuestionCard
        key={askKey}
        memoryKey={askKey}
        prompt={card.prompt}
        isSubmitting={submitting}
        isCancelling={cancelling}
        answerInputRef={answerInputRef}
        onAnswer={(selections) => {
          if (submittingRef.current) {
            return
          }
          submittingRef.current = true
          const attempt = ++attemptRef.current
          const result = sendAnswer(card.prompt, selections, (delivered) => {
            if (!activeRef.current || attempt !== attemptRef.current) {
              return
            }
            settle()
            if (delivered === true) {
              onDismiss()
            } else {
              sayUndelivered(delivered)
            }
          })
          if (result.settleAfterMs <= 0) {
            // Keep the card retryable if its PTY disappeared before submission.
            settle()
            return
          }
          setSubmitting(true)
        }}
        onCollapse={onCollapse}
        shouldFocus={shouldFocus}
        onCancel={() => {
          if (card.prompt.replyAsMessage) {
            // The agent is not waiting on this card, and Escape would interrupt its turn.
            onDismiss()
            return
          }
          if (cancellingRef.current) {
            return
          }
          // Part of an answer still on its way may have arrived, whatever becomes of the Escape.
          const answering = submittingRef.current
          settle()
          const attempt = ++attemptRef.current
          cancellingRef.current = true
          setCancelling(true)
          submittingRef.current = true
          setSubmitting(true)
          void cancelAsk()
            .catch((error: unknown) => (isRuntimeRequestUnsent(error) ? false : 'unknown'))
            .then((delivered) => {
              if (!activeRef.current || attempt !== attemptRef.current) {
                return
              }
              settle()
              if (delivered === true) {
                onDismiss()
              } else {
                sayUndelivered(answering ? 'unknown' : delivered)
              }
            })
        }}
      />
    )
  }
  const choose = (raw: string): void => {
    if (submittingRef.current) {
      return
    }
    submittingRef.current = true
    const attempt = ++attemptRef.current
    setSubmitting(true)
    void sendChoice(raw, card.approval.startupDialog)
      .catch(() => 'unknown' as const)
      .then((delivered) => {
        if (!activeRef.current || attempt !== attemptRef.current) {
          return
        }
        // The dialog stays up until its status settles; keep the lock so no message types into it.
        if (delivered === true && card.approval.startupDialog) {
          return
        }
        settle()
        if (delivered === true) {
          onDismiss()
        } else if (delivered === 'unknown' || !card.approval.startupDialog) {
          // A startup dialog refuses a choice aimed at a screen that has already changed.
          sayUndelivered(delivered)
        }
      })
  }
  return (
    <NativeChatApprovalCard
      approval={card.approval}
      shouldFocus={shouldFocus}
      isSubmitting={submitting}
      onChoose={choose}
      onCollapse={onCollapse}
      onOpenTerminal={onAnswerInTerminal}
      parsedFromTerminal
    />
  )
}
