// Pieces of the question card: another surface's look and draft for it, Enter on the card, Escape to fold it, and its box classes.
import { useEffect, useEffectEvent, useLayoutEffect, useRef, type RefObject } from 'react'
import { Button } from '@/components/ui/button'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { endInterruptedMessage } from '@/lib/text-input/focus/native-chat-prompt-card-draft-handoff'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatQuestionText } from './NativeChatQuestionText'
import { splitNativeChatQuestionLead } from './native-chat-question-lead'
import { focusPromptCard } from '@/lib/text-input/focus/use-native-chat-prompt-card-focus'
import type { AgentJournalFreeTextInput } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AskAnswerSelection } from '../../../../../shared/native-chat/input/questions/native-chat-ask-answer'
import type { NativeChatQuestionAnswerDraftKey } from './native-chat-question-answer-draft'
import type { AskPrompt } from '../../../../../shared/native-chat/input/questions/native-chat-ask-types'
import type { NativeChatQuestionAttachments } from './use-native-chat-question-attachments'

/** Past this an unsplit question is a paragraph, too heavy to set in semibold. */
const SHORT_QUESTION_CHARS = 120

/** Another surface's own look for the question card. */
export type NativeChatQuestionCardLook = {
  /** The outer frame, where the surface's fill and gutter differ from chat's. */
  frameClassName?: string
  /** Emphasis on the bordered body. */
  surfaceClassName?: string
  /** A line below the band question (who asks, and that it waits on you). */
  header?: React.ReactNode
  /** Draws the question's words in place of the plain heading (an item clamps a long ask). */
  renderQuestion?: (content: string) => React.ReactNode
}

/** An answer in progress the card starts from and reports back to, kept by its surface across remounts
 *  (an item's ask keeps the owner's picks and words until they send or recover them). */
export type NativeChatQuestionCardDraft = {
  selections: number[][]
  otherText: string[]
  onChange: (selections: number[][], otherText: string[]) => void
}

export type NativeChatQuestionCardProps = {
  prompt: AskPrompt
  /** Whether the snapshotted answer is still being delivered to the agent. */
  isSubmitting?: boolean
  isCancelling?: boolean
  /** Deliver the chosen answer (per-question option indices + free text). */
  onAnswer: (selections: AskAnswerSelection[]) => void
  allowOther?: boolean | readonly boolean[]
  freeTextInputs?: readonly (AgentJournalFreeTextInput | undefined)[]
  /** Dismiss the prompt (sends Escape to the agent). Without it (an item's question has nothing
   *  to dismiss) the card has no ×, and an unanswered last step shows Submit, off, instead of Skip. */
  onCancel?: () => void
  /** A caller that can dismiss but needs every answer returns to an unanswered step. */
  requiresEveryAnswer?: boolean
  /** Fold the card to a strip and give the input back, writing nothing; Escape does too. */
  onCollapse?: () => void
  /** Take focus when the card takes the input region; number keys pick while it holds. */
  shouldFocus?: boolean
  /** With a message box still shown below: keys pressed inside the card are for the card. */
  takesFocusedKeys?: boolean
  /** Paste target while the card replaces the composer. */
  answerInputRef?: RefObject<HTMLTextAreaElement | null>
  /** Another surface's own look for the card (an item page's open question). */
  look?: NativeChatQuestionCardLook
  draft?: NativeChatQuestionCardDraft
  /** The prompt's identity in its chat, so a half-made answer survives the chat view being released. */
  memoryKey?: string
  /** Where the chat's saved drafts also keep that answer, so it survives a window reload. */
  savedAnswer?: NativeChatQuestionAnswerDraftKey
  /** A card drawn flush on top (the dock's usage-limit card); the card squares its top corners under it. */
  joinedAbove?: React.ReactNode
  attachments?: NativeChatQuestionAttachments
}

/** Reports the card's picks and words to its draft as they change. */
export function useReportNativeChatQuestionDraft(
  draft: NativeChatQuestionCardDraft | undefined,
  selections: number[][],
  otherText: string[]
): void {
  const report = useEffectEvent(() => draft?.onChange(selections, otherText))
  useEffect(() => report(), [selections, otherText])
}

/** Escape closes an active context overlay first, then folds the card unless it comes from a text field. */
export function foldNativeChatQuestionOnEscape(
  event: React.KeyboardEvent<HTMLElement>,
  collapse: (() => void) | undefined,
  overlayRef?: RefObject<{ escape: () => boolean } | null>
): void {
  if (event.key === 'Escape' && !event.nativeEvent.isComposing && overlayRef?.current?.escape()) {
    event.preventDefault()
    event.stopPropagation()
    return
  }
  if (
    event.key === 'Escape' &&
    !event.nativeEvent.isComposing &&
    collapse &&
    !isEditableTarget(event.target)
  ) {
    event.preventDefault()
    event.stopPropagation()
    endInterruptedMessage(event.currentTarget)
    collapse()
  }
}

/** Enter on the card itself confirms an answered step; a child's own Enter never lands here as target.
 *  True when it took the key. */
export function confirmNativeChatQuestionOnCardEnter(
  event: React.KeyboardEvent,
  answered: boolean,
  confirm: () => void
): boolean {
  const modified = event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.repeat
  if (
    event.key !== 'Enter' ||
    event.target !== event.currentTarget ||
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    modified
  ) {
    return false
  }
  event.preventDefault()
  if (answered) {
    confirm()
  }
  return true
}

/** Keep focus inside the card when stepping disables the clicked Back or Next button. */
export function useReclaimQuestionStepFocus(
  cardRef: RefObject<HTMLElement | null>,
  step: number
): () => void {
  const reclaimRef = useRef(false)
  useLayoutEffect(() => {
    if (!reclaimRef.current) {
      return
    }
    reclaimRef.current = false
    const card = cardRef.current
    const active = document.activeElement
    if (
      card &&
      (!card.contains(active) || (active instanceof HTMLElement && active.matches(':disabled')))
    ) {
      focusPromptCard(card)
    }
  }, [cardRef, step])
  return () => {
    reclaimRef.current = Boolean(cardRef.current?.contains(document.activeElement))
  }
}

export function renderNativeChatQuestion(
  content: string,
  renderQuestion?: (content: string) => React.ReactNode
): React.ReactNode {
  if (renderQuestion) {
    return renderQuestion(content)
  }
  const { lead, detail } = splitNativeChatQuestionLead(content)
  const textClassName = 'break-words [overflow-wrap:anywhere] [&_p]:my-0 [&_.native-chat-p+p]:mt-2'
  return (
    <>
      <NativeChatQuestionText
        content={lead}
        className={cn(
          textClassName,
          detail || content.length <= SHORT_QUESTION_CHARS ? 'font-semibold' : 'font-medium'
        )}
      />
      {detail ? (
        <NativeChatQuestionText
          content={detail}
          className={cn(textClassName, 'mt-2 text-muted-foreground [&_li+li]:mt-1.5')}
        />
      ) : null}
    </>
  )
}

/** The bordered body. */
export function nativeChatQuestionSurfaceClassName(
  joined: boolean,
  look?: NativeChatQuestionCardLook
): string {
  return cn(
    'native-chat-question-card-surface native-chat-needs-you-tone native-chat-needs-you-edge relative z-[1] flex min-h-0 flex-col overflow-hidden rounded-xl border border-question-card-border bg-chat-canvas bg-[linear-gradient(var(--chat-composer-surface),var(--chat-composer-surface))]',
    joined ? 'rounded-t-none' : 'shadow-sm',
    look?.surfaceClassName
  )
}

export function nativeChatQuestionFooterClassName(inlineAnswer: boolean): string {
  return cn(
    'native-chat-question-card-footer relative flex shrink-0 flex-wrap gap-x-2 gap-y-1.5 px-3 pb-3.5',
    inlineAnswer ? 'items-end justify-end pt-2' : 'items-center pt-2'
  )
}

export function QuestionFooterBackButtons(p: {
  stepBack?: () => void
  stepBackDisabled?: boolean
  draftBack?: () => void
  disabled: boolean
  full?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const draftRef = useRef<HTMLButtonElement>(null)
  const hasDraftBack = Boolean(p.draftBack)
  useLayoutEffect(() => {
    if (hasDraftBack) {
      draftRef.current?.focus({ preventScroll: true })
    }
  }, [hasDraftBack])
  const base = { type: 'button', variant: 'ghost-muted', size: 'sm' } as const
  const draftBtn = p.draftBack && (
    <Button {...base} ref={draftRef} disabled={p.disabled} onClick={p.draftBack}>
      {t('components.native-chat.question.backToDraft', 'Back to draft')}
    </Button>
  )
  return (
    <>
      {p.stepBack && (
        <Button {...base} disabled={p.stepBackDisabled} onClick={p.stepBack} className="-ml-0.5">
          {t('components.native-chat.question.back', 'Back')}
        </Button>
      )}
      {draftBtn && p.full ? (
        <div className="order-first flex basis-full justify-start">{draftBtn}</div>
      ) : (
        draftBtn
      )}
    </>
  )
}
