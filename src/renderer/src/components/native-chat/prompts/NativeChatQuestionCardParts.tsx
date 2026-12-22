// Pieces of the question card: another surface's look and draft for it, Enter on the card, Escape to fold it, and its box classes.
import { useEffect, useEffectEvent, type RefObject } from 'react'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { cn } from '@/lib/class-names'
import type { AgentJournalFreeTextInput } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AskAnswerSelection } from '../../../../../shared/native-chat/input/questions/native-chat-ask-answer'
import type { AskPrompt } from '../../../../../shared/native-chat/input/questions/native-chat-ask-types'
import type { NativeChatQuestionAttachments } from './use-native-chat-question-attachments'
import { NativeChatQuestionOption } from './NativeChatQuestionOption'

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
  /** Whether a single-select pick and typed words go together; off (a host that takes only one of
   *  them), each clears the other. */
  singlePickTakesNote?: boolean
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
  /** Paste target while the card replaces the composer. */
  answerInputRef?: RefObject<HTMLTextAreaElement | null>
  /** Another surface's own look for the card (an item page's open question). */
  look?: NativeChatQuestionCardLook
  draft?: NativeChatQuestionCardDraft
  /** The prompt's identity in its chat, so a half-made answer survives the chat view being released. */
  memoryKey?: string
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

/** Escape folds the card, unless it comes from a text field: Escape there is editing, and folding would
 *  hide the draft. */
export function foldNativeChatQuestionOnEscape(
  event: React.KeyboardEvent,
  collapse: (() => void) | undefined
): void {
  if (
    event.key === 'Escape' &&
    !event.nativeEvent.isComposing &&
    collapse &&
    !isEditableTarget(event.target)
  ) {
    event.preventDefault()
    event.stopPropagation()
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

export function NativeChatQuestionOptionList({
  options,
  picked,
  disabled,
  onPick,
  onAddNote
}: {
  options: AskPrompt['questions'][number]['options']
  picked: readonly number[]
  disabled: boolean
  onPick: (optionIndex: number, via?: 'enter') => void
  onAddNote?: (optionIndex: number) => void
}): React.JSX.Element {
  return (
    // Padded so each tile's outside focus outline clears the scroll clip.
    <div
      // Two choices stay in view to compare before the transcript keeps its larger share.
      data-native-chat-dock-floor-items={2}
      className="native-chat-question-card-options min-h-0 shrink-0 overflow-visible px-3.5 pt-2.5 pb-1"
    >
      <div data-native-chat-dock-content className="flex flex-col gap-1.5">
        {options.map((opt, i) => (
          <NativeChatQuestionOption
            key={`${i}:${opt.label}`}
            badge={String(i + 1)}
            label={opt.label}
            description={opt.description}
            preview={opt.preview}
            selected={picked.includes(i)}
            disabled={disabled}
            onSelect={() => onPick(i)}
            onEnter={() => onPick(i, 'enter')}
            onAddNote={onAddNote ? () => onAddNote(i) : undefined}
          />
        ))}
      </div>
    </div>
  )
}

/** The bordered body under the band. */
export function nativeChatQuestionSurfaceClassName(
  joined: boolean,
  typedOnly: boolean,
  look?: NativeChatQuestionCardLook
): string {
  return cn(
    'native-chat-question-card-surface scrollbar-sleek relative z-[1] flex min-h-0 flex-col rounded-xl border border-primary/28 bg-chat-canvas bg-[linear-gradient(var(--chat-composer-surface),var(--chat-composer-surface))]',
    joined ? 'rounded-t-none' : 'shadow-sm',
    // Not a scroller without options: a short dock gives up transcript room before it hides the answer.
    typedOnly ? 'overflow-hidden' : 'overflow-y-auto',
    look?.surfaceClassName
  )
}

export function nativeChatQuestionFooterClassName(typedOnly: boolean, hasBack: boolean): string {
  return cn(
    'native-chat-question-card-footer relative flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1',
    typedOnly ? 'p-1.5' : 'px-3.5 pt-3 pb-3.5',
    hasBack && '@container/question-footer'
  )
}
