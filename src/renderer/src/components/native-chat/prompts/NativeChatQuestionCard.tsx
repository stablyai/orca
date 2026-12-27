import { useLayoutEffect, useRef, useState } from 'react'
import { useNativeChatQuestionForm } from './use-native-chat-question-form'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { CONFIRM_LABEL, NativeChatQuestionConfirmButton } from './NativeChatQuestionConfirmButton'
import {
  NativeChatQuestionCardHeader,
  nativeChatQuestionCardLabel
} from './NativeChatQuestionCardHeader'
import { NativeChatQuestionAnswerField } from './NativeChatQuestionAnswerField'
import { QuestionContextOverlay } from './NativeChatQuestionContextOverlay'
import { NativeChatQuestionAttachmentChips } from './NativeChatQuestionAttachments'
import type { AskAnswerSelection } from '../../../../../shared/native-chat/input/questions/native-chat-ask-answer'
import { usePromptCardColumn } from './NativeChatPromptCollapse'
import { useNativeChatPromptCardFocus } from '@/lib/text-input/focus/use-native-chat-prompt-card-focus'
import { useNativeChatQuestionAutoAdvance } from './use-native-chat-question-auto-advance'
import { useNativeChatQuestionKeys } from './use-native-chat-question-keys'
import { useNativeChatQuestionStepHeight } from './use-native-chat-question-step-height'
import {
  foldNativeChatQuestionOnEscape,
  NativeChatQuestionOptionList,
  confirmNativeChatQuestionOnCardEnter,
  nativeChatQuestionFooterClassName,
  nativeChatQuestionSurfaceClassName,
  QuestionFooterBackButtons,
  renderNativeChatQuestion,
  useReclaimQuestionStepFocus,
  type NativeChatQuestionCardProps
} from './NativeChatQuestionCardParts'
import { useNativeChatDockRefit } from '../pane/dock/use-native-chat-dock-fit'
import {
  askAcceptsEmptyAnswer,
  askConfirmAction,
  askQuestionShowsPreviews,
  askConfirmLabel,
  askTypedText,
  askUnansweredRequired,
  toggleAskOption
} from '../../../../../shared/native-chat/input/questions/native-chat-ask-card-rules'
import {
  nativeChatQuestionShownPicks,
  TYPED_ANSWER,
  withNativeChatQuestionTypedAnswer
} from './native-chat-question-pick-and-note'

/** Single-select advances after a pick; multi-select confirms explicitly, and multi-question prompts retain earlier answers. */
export function NativeChatQuestionCard({
  prompt,
  isSubmitting = false,
  isCancelling = false,
  onAnswer,
  allowOther = true,
  singlePickTakesNote = true,
  freeTextInputs,
  onCancel,
  requiresEveryAnswer = false,
  onCollapse,
  shouldFocus = false,
  answerInputRef,
  look,
  draft,
  memoryKey,
  joinedAbove = null,
  attachments
}: NativeChatQuestionCardProps): React.JSX.Element {
  const t = useTranslate()
  const column = usePromptCardColumn('px-3 pb-4 sm:px-4')
  const cardRef = useRef<HTMLDivElement>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const headerRef = useRef<HTMLDivElement>(null)
  const overlayRef = useRef<{ escape: () => boolean; returnToDraft: () => void } | null>(null)
  const [showBack, setShowBack] = useState(false)
  const blocked = isSubmitting || isCancelling
  // An upload still on its way holds the answer, as it holds a message.
  const waitsOnFiles = attachments?.pending === true
  const autoAdvance = useNativeChatQuestionAutoAdvance(blocked)
  const { index, setIndex, selections, setSelections, otherText, setOtherText } =
    useNativeChatQuestionForm({ prompt, freeTextInputs, draft, memoryKey })
  useNativeChatPromptCardFocus(cardRef, shouldFocus, index)
  useNativeChatQuestionStepHeight(surfaceRef, index)
  // Holds a sent answer until the next commit, which carries the caller's own pending state;
  // after it, isSubmitting decides, so a refused, thrown or failed send leaves the card retryable.
  const latchRef = useRef(false)
  const blockedRef = useRef(blocked)
  const [attempt, setAttempt] = useState(0)
  useLayoutEffect(() => {
    latchRef.current = false
  }, [attempt])
  useLayoutEffect(() => {
    blockedRef.current = blocked || waitsOnFiles
  }, [blocked, waitsOnFiles])
  const noteStepFocus = useReclaimQuestionStepFocus(cardRef, index)
  useNativeChatDockRefit(cardRef, true, [index, attachments?.list(index).length ?? 0])

  const total = prompt.questions.length
  const isLast = index === total - 1
  const q = prompt.questions[index]!
  const questionAllowsOther = Array.isArray(allowOther) ? (allowOther[index] ?? false) : allowOther
  const freeTextInput = freeTextInputs?.[index]
  // Files ride the typed answer, unless the agent checks that text against a type.
  const takesFiles = questionAllowsOther && !freeTextInput?.typedValue
  useLayoutEffect(
    () => attachments?.setQuestion(index, takesFiles),
    [attachments, index, takesFiles]
  )
  const showsPreviews = askQuestionShowsPreviews(q)
  // A typed-answer-only step drops the icons, so its question, answer and the composer share one text edge.
  const typedOnly = q.options.length === 0
  // Single-question cards with options put Skip/Submit at the right end of the pinned answer row.
  const inlineAnswerSubmit = total === 1 && questionAllowsOther && !typedOnly
  const answerPlaceholder =
    freeTextInput?.placeholder ??
    t('components.native-chat.question.otherPlaceholder', 'Type your answer')
  const acceptsEmpty = (qi: number): boolean =>
    askAcceptsEmptyAnswer(prompt.questions[qi], freeTextInputs?.[qi])
  const typedText = (qi: number, oth = otherText): string =>
    askTypedText(oth[qi] ?? '', freeTextInputs?.[qi])

  const typedAnswerChosen = (qi: number, sel = selections, oth = otherText): boolean =>
    acceptsEmpty(qi) || ((sel[qi] ?? []).includes(TYPED_ANSWER) && typedText(qi, oth).length > 0)

  // Whether a step holds picks and typed text together; otherwise each clears the other.
  const takesPickAndNote = (qi: number): boolean =>
    prompt.questions[qi]?.multiSelect === true || singlePickTakesNote
  // Rows, digits, Enter, the footer and stepping all read the choices as shown, never as kept.
  const shownPicks = (qi: number, sel = selections, oth = otherText): number[] =>
    nativeChatQuestionShownPicks(sel[qi] ?? [], takesPickAndNote(qi), typedText(qi, oth).length > 0)

  const chooseTypedAnswer = (qi: number): void =>
    setSelections((prev) => withNativeChatQuestionTypedAnswer(prev, qi, takesPickAndNote(qi)))

  const pickedOptions = (qi: number, sel = selections, oth = otherText): number[] =>
    shownPicks(qi, sel, oth).filter((choice) => choice !== TYPED_ANSWER)
  const attachedPaths = (qi: number): string[] =>
    (attachments?.list(qi) ?? []).flatMap(({ path }) => (path ? [path] : []))

  const setOther = (qi: number, value: string): void => {
    autoAdvance.cancel()
    setOtherText((prev) => {
      const next = [...prev]
      next[qi] = value
      return next
    })
    if (value.trim().length > 0) {
      chooseTypedAnswer(qi)
    }
  }

  // By picked option, not label: a provider may offer a choice whose label is empty.
  // A file alone answers the question, through its typed answer.
  const answeredAt = (qi: number, sel = selections, oth = otherText): boolean =>
    pickedOptions(qi, sel, oth).length > 0 ||
    typedAnswerChosen(qi, sel, oth) ||
    attachedPaths(qi).length > 0
  const currentAnswered = answeredAt(index)
  const anyAnswered = prompt.questions.some((_, i) => answeredAt(i))
  // With nothing to dismiss (an item's ask), only a whole answer goes: Submit waits for every step.
  const nothingToSend = !onCancel && isLast && prompt.questions.some((_, i) => !answeredAt(i))
  const waitsForAnswer = q.required === true && !currentAnswered
  const unansweredRequired = askUnansweredRequired(prompt.questions, (i) => answeredAt(i))
  const confirmLabel = askConfirmLabel(
    currentAnswered || waitsForAnswer,
    isLast,
    anyAnswered || nothingToSend,
    unansweredRequired !== -1 && unansweredRequired !== index
  )
  const confirmBlocked = askConfirmAction({ isLast, anyAnswered, waitsForAnswer }) === 'stay'
  // A caller that needs every answer sends Submit to the open step instead of skipping it.
  const canSkipSteps = !nothingToSend && !requiresEveryAnswer && !waitsForAnswer
  const skipAndSubmit = confirmLabel === 'submit' && !currentAnswered && total > 1 && canSkipSteps
  const outlinedConfirm =
    skipAndSubmit || nothingToSend || (requiresEveryAnswer && !currentAnswered)
  const currentTypedAnswerChosen = typedAnswerChosen(index)

  const submitAll = (sel: number[][], oth: string[]): void => {
    if (latchRef.current || blockedRef.current) {
      return
    }
    const resolved: AskAnswerSelection[] = prompt.questions.map((_, i) => ({
      indices: pickedOptions(i, sel, oth),
      other: typedAnswerChosen(i, sel, oth) ? typedText(i, oth) : '',
      attachments: attachments?.sentPaths(i)
    }))
    const answeredSteps = resolved.map(
      (s, i) => s.indices.length > 0 || !!s.other || !!s.attachments?.length || acceptsEmpty(i)
    )
    // With nothing to dismiss, or a caller that needs every answer, only a whole answer goes, from
    // any path (pick, Enter, Submit): an empty step is shown instead.
    const firstEmpty = onCancel && !requiresEveryAnswer ? -1 : answeredSteps.indexOf(false)
    if (firstEmpty !== -1) {
      goTo(firstEmpty)
    } else if (answeredSteps.some(Boolean)) {
      latchRef.current = true
      // Queued before onAnswer, so even a throwing send commits and releases the latch.
      setAttempt((value) => value + 1)
      onAnswer(resolved)
    }
  }

  // Submit from an explicit snapshot so the latest pick cannot be lost to asynchronous state updates.
  const advanceOrSubmit = (sel: number[][], oth: string[]): void => {
    if (isLast) {
      const unanswered = askUnansweredRequired(prompt.questions, (i) => answeredAt(i, sel, oth))
      if (unanswered === -1) {
        submitAll(sel, oth)
      } else {
        goTo(unanswered)
      }
    } else {
      goTo(index + 1)
    }
  }

  // Briefly show a single-select pick before advancing; clicking it again retracts it, while Enter on
  // the chosen row confirms. With previews or a typed note, a pick stays put until confirmed; where a
  // pick takes no note, it clears the typed text from the answer (not the field) and advances. With
  // previews, a digit only focuses its row.
  const pickOption = (
    optionIndex: number,
    via: 'pointer' | 'digit' | 'enter' | 'note' = 'pointer'
  ): void => {
    if (blocked) {
      return
    }
    const cur = shownPicks(index)
    // Focus first, so Enter after any digit acts on the row that digit named.
    if (showsPreviews && via === 'digit') {
      cardRef.current
        ?.querySelectorAll<HTMLButtonElement>('[data-native-chat-question-option]')
        [optionIndex]?.focus()
    }
    const hasNote = takesPickAndNote(index) && typedAnswerChosen(index)
    // Enter on a chosen single-select row does what the footer says (Next/Submit), never deselects.
    // A preview row clicked again stays, unless there is a note to send alone.
    const keepsRow =
      via === 'note' || (showsPreviews && !hasNote) || (via === 'enter' && !q.multiSelect)
    autoAdvance.cancel()
    if (cur.includes(optionIndex) && keepsRow) {
      if (via === 'enter') {
        confirm(true)
      }
      return
    }
    const picked = !cur.includes(optionIndex)
    // A single-select swap replaces the other pick, not the note beside it.
    const chosen = toggleAskOption(pickedOptions(index), optionIndex, q.multiSelect)
    if (takesPickAndNote(index)) {
      chosen.push(...cur.filter((choice) => choice === TYPED_ANSWER))
    }
    const next = selections.map((s, i) => (i === index ? chosen : s))
    setSelections(next)
    if (picked && !q.multiSelect && !showsPreviews && !hasNote && via !== 'note') {
      autoAdvance.schedule(() => advanceOrSubmit(next, otherText))
    }
  }

  // Picks without sending, and hands the note field the cursor; a blocked card, which picks
  // nothing, keeps the cursor where it is.
  const addNote = (optionIndex: number): void => {
    pickOption(optionIndex, 'note')
    const card = blocked ? null : cardRef.current
    card?.querySelector<HTMLElement>('[data-native-chat-answer-field]')?.focus()
  }
  const offersNote =
    questionAllowsOther && !q.multiSelect && !showsPreviews && takesPickAndNote(index)

  const confirm = (fromKeyboard = false): void => {
    autoAdvance.cancel()
    if (blocked) {
      return
    }
    const action = askConfirmAction({ isLast, anyAnswered, fromKeyboard, waitsForAnswer })
    if (action === 'proceed') {
      advanceOrSubmit(selections, otherText)
    } else if (action === 'cancel') {
      onCancel?.()
    }
  }

  // Leaving the question by any other route drops a pending auto-advance.
  const goTo = (questionIndex: number): void => {
    autoAdvance.cancel()
    noteStepFocus()
    setIndex(Math.max(0, Math.min(questionIndex, total - 1)))
  }
  useNativeChatQuestionKeys(
    cardRef,
    shouldFocus && !isSubmitting,
    q.options.length,
    pickOption,
    (delta) => {
      const next = index + delta
      if (next < 0 || next >= total) {
        return false
      }
      goTo(next)
      return true
    }
  )
  const cancel = onCancel ? () => (autoAdvance.cancel(), onCancel()) : undefined
  const collapse = onCollapse ? () => (autoAdvance.cancel(), onCollapse()) : undefined
  const answerField = questionAllowsOther ? (
    <NativeChatQuestionAnswerField
      step={index}
      multiline={freeTextInput?.multiline === true}
      singleLine={freeTextInput !== undefined && freeTextInput.multiline !== true}
      compact={typedOnly}
      inline={inlineAnswerSubmit}
      value={otherText[index] ?? ''}
      chosen={currentTypedAnswerChosen}
      disabled={isSubmitting}
      takesFocus={q.options.length === 0}
      placeholder={answerPlaceholder}
      inputRef={answerInputRef}
      onChange={(value) => setOther(index, value)}
      onPointerChoose={() => {
        autoAdvance.cancel()
        if ((otherText[index] ?? '').trim()) {
          chooseTypedAnswer(index)
        }
      }}
      onEnter={() => confirm(true)}
      attach={takesFiles ? attachments : undefined}
      onAttachStart={autoAdvance.cancel}
    />
  ) : null
  const attachmentChips =
    attachments && takesFiles ? (
      <NativeChatQuestionAttachmentChips
        className={cn(inlineAnswerSubmit ? 'mb-1 basis-full px-2' : 'mx-4 mt-2')}
        files={attachments.list(index)}
        hostEnvironmentId={attachments.hostEnvironmentId}
        onRemove={isSubmitting ? undefined : attachments.remove}
      />
    ) : null

  return (
    <div
      ref={cardRef}
      data-native-chat-prompt-card-focus={shouldFocus || undefined}
      data-native-chat-question-card
      data-native-chat-composer-scope={attachments?.dropScope}
      // How many choices its digit keys pick, for a surface that sends other typing elsewhere.
      data-native-chat-question-options={q.options.length}
      role="group"
      aria-label={nativeChatQuestionCardLabel(t, q, index, total)}
      tabIndex={-1}
      // The card opens focused but must not look picked or ringed; options draw their own focus.
      className={cn(
        'flex min-h-0 shrink flex-col bg-chat-pane outline-none [[data-native-chat-dock-fit~=dock]_[data-native-chat-dock]_&]:shrink-0',
        look?.frameClassName
      )}
      aria-busy={isSubmitting}
      onKeyDown={(event) => {
        if (!confirmNativeChatQuestionOnCardEnter(event, currentAnswered, () => confirm(true))) {
          foldNativeChatQuestionOnEscape(event, isSubmitting ? undefined : collapse, overlayRef)
        }
      }}
    >
      <div className={cn(column, 'flex min-h-0 flex-col')}>
        <div
          className={cn(
            'flex min-h-0 flex-col',
            joinedAbove !== null &&
              'rounded-xl shadow-sm [&_[data-native-chat-joined-card]]:border-question-card-border'
          )}
        >
          {joinedAbove}
          <div
            ref={surfaceRef}
            className={nativeChatQuestionSurfaceClassName(joinedAbove !== null, look)}
          >
            <div
              ref={scrollRef}
              data-native-chat-dock-clip
              data-native-chat-typed-only={typedOnly || undefined}
              className="native-chat-question-card-scroll scrollbar-sleek flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
            >
              <NativeChatQuestionCardHeader
                headerRef={headerRef}
                index={index}
                total={total}
                question={renderNativeChatQuestion(q.question, look?.renderQuestion)}
                disabled={isSubmitting}
                cancelDisabled={isCancelling}
                onCollapse={collapse}
                onCancel={cancel}
              />
              {look?.header}
              <div
                data-native-chat-dock-unsqueezed
                className="native-chat-question-card-body flex min-h-0 shrink-0 flex-col overflow-visible"
              >
                {q.options.length > 0 ? (
                  <NativeChatQuestionOptionList
                    question={q}
                    picked={shownPicks(index)}
                    disabled={isSubmitting}
                    onPick={pickOption}
                    onAddNote={offersNote ? addNote : undefined}
                  />
                ) : null}
                {!inlineAnswerSubmit ? answerField : null}
                {!inlineAnswerSubmit ? attachmentChips : null}
              </div>
            </div>
            <div
              data-native-chat-dock-pinned
              className={nativeChatQuestionFooterClassName(inlineAnswerSubmit)}
            >
              {inlineAnswerSubmit && attachmentChips}
              {inlineAnswerSubmit && answerField}
              <QuestionFooterBackButtons
                stepBack={!inlineAnswerSubmit && total > 1 ? () => goTo(index - 1) : undefined}
                stepBackDisabled={isSubmitting || index === 0}
                draftBack={showBack ? () => overlayRef.current?.returnToDraft() : undefined}
                disabled={isSubmitting}
                full={inlineAnswerSubmit}
              />
              <NativeChatQuestionConfirmButton
                label={
                  isSubmitting
                    ? t('components.native-chat.question.sending', 'Sending…')
                    : skipAndSubmit
                      ? t('components.native-chat.question.skipAndSubmit', 'Skip and submit')
                      : CONFIRM_LABEL[confirmLabel]()
                }
                answered={confirmLabel !== 'skip' && !outlinedConfirm}
                disabled={blocked || waitsOnFiles || nothingToSend || confirmBlocked}
                onConfirm={() => confirm()}
              />
            </div>
            <QuestionContextOverlay
              card={{ prompt, stepIndex: index, look, onBack: setShowBack }}
              scrollRef={scrollRef}
              headerRef={headerRef}
              actionsRef={overlayRef}
            />
          </div>
        </div>
      </div>
    </div>
  )
}
