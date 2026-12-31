import { useLayoutEffect, useRef, useState } from 'react'
import { useNativeChatQuestionForm } from './use-native-chat-question-form'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatQuestionOption } from './NativeChatQuestionOption'
import { CONFIRM_LABEL, NativeChatQuestionConfirmButton } from './NativeChatQuestionConfirmButton'
import {
  NativeChatQuestionCardHeader,
  nativeChatQuestionCardLabel
} from './NativeChatQuestionCardHeader'
import { NativeChatQuestionAnswerField } from './NativeChatQuestionAnswerField'
import { QuestionContextOverlay } from './NativeChatQuestionContextOverlay'
import { NativeChatQuestionAttachmentChips } from './NativeChatQuestionAttachments'
import type { AskAnswerSelection } from '#shared/native-chat/input/questions/native-chat-ask-answer'
import { usePromptCardColumn } from './NativeChatPromptCollapse'
import { useReadBeforePress } from './use-read-before-press'
import { useNativeChatPromptCardFocus } from '@/lib/text-input/focus/use-native-chat-prompt-card-focus'
import { useNativeChatQuestionAutoAdvance } from './use-native-chat-question-auto-advance'
import { useNativeChatQuestionKeys } from './use-native-chat-question-keys'
import { useNativeChatQuestionStepHeight } from './use-native-chat-question-step-height'
import {
  foldNativeChatQuestionOnEscape,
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
} from '#shared/native-chat/input/questions/native-chat-ask-card-rules'

// Reserve a non-option index so single-select holds either an option or typed text.
const TYPED_ANSWER = -1

/** Single-select advances after a pick; multi-select confirms explicitly, and multi-question prompts retain earlier answers. */
export function NativeChatQuestionCard({
  prompt,
  isSubmitting = false,
  isCancelling = false,
  onAnswer,
  allowOther = true,
  freeTextInputs,
  onCancel,
  requiresEveryAnswer = false,
  onCollapse,
  shouldFocus = false,
  takesFocusedKeys = false,
  answerInputRef,
  look,
  draft,
  memoryKey,
  savedAnswer,
  joinedAbove = null,
  attachments
}: NativeChatQuestionCardProps): React.JSX.Element {
  const t = useTranslate()
  const column = usePromptCardColumn('px-3 pb-4 sm:px-4')
  const cardRef = useRef<HTMLDivElement>(null)
  const localAnswerRef = useRef<HTMLTextAreaElement>(null)
  const answerRef = answerInputRef ?? localAnswerRef
  const surfaceRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const headerRef = useRef<HTMLDivElement>(null)
  const overlayRef = useRef<{ escape: () => boolean; returnToDraft: () => void } | null>(null)
  const clickedStepRef = useRef<number | null>(null)
  const steppedRef = useRef(false)
  const [showBack, setShowBack] = useState(false)
  const blocked = isSubmitting || isCancelling
  // An upload still on its way holds the answer, as it holds a message.
  const waitsOnFiles = attachments?.pending === true
  const autoAdvance = useNativeChatQuestionAutoAdvance(blocked)
  const { index, setIndex, selections, setSelections, otherText, setOtherText } =
    useNativeChatQuestionForm({ prompt, freeTextInputs, draft, memoryKey, savedAnswer })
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

  // Picking an option deselects typed text without erasing it from the field.
  const typedAnswerChosen = (qi: number, sel = selections, oth = otherText): boolean =>
    acceptsEmpty(qi) || ((sel[qi] ?? []).includes(TYPED_ANSWER) && typedText(qi, oth).length > 0)

  const chooseTypedAnswer = (qi: number): void => {
    setSelections((prev) => {
      const cur = prev[qi] ?? []
      if (cur.includes(TYPED_ANSWER)) {
        return prev
      }
      const chosen = prompt.questions[qi]?.multiSelect ? [...cur, TYPED_ANSWER] : [TYPED_ANSWER]
      return prev.map((s, i) => (i === qi ? chosen : s))
    })
  }

  const pickedOptions = (qi: number, sel = selections): number[] =>
    (sel[qi] ?? []).filter((choice) => choice !== TYPED_ANSWER)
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
    pickedOptions(qi, sel).length > 0 ||
    typedAnswerChosen(qi, sel, oth) ||
    attachedPaths(qi).length > 0
  const currentAnswered = answeredAt(index)
  const wasRead = useReadBeforePress(surfaceRef)
  // Not `currentAnswered`: an optional question counts as answered while nobody touched it.
  const ownAnswer =
    pickedOptions(index).length > 0 ||
    typedText(index).trim() !== '' ||
    attachedPaths(index).length > 0
  // Only the card's appearance takes reading time: its own steps follow the person's own answers.
  const accepts = (event: React.UIEvent | KeyboardEvent): boolean =>
    wasRead(event, ownAnswer || steppedRef.current)
  const refuseUnread = (event: React.MouseEvent | React.KeyboardEvent): void => {
    if (!accepts(event)) {
      event.preventDefault()
      event.stopPropagation()
    }
  }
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
      indices: pickedOptions(i, sel),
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
  // the chosen row confirms. With previews, a pick stays put and a digit only focuses its row.
  const pickOption = (
    optionIndex: number,
    via: 'pointer' | 'digit' | 'enter' = 'pointer'
  ): void => {
    if (blocked) {
      return
    }
    const cur = selections[index] ?? []
    // Focus first, so Enter after any digit acts on the row that digit named.
    if (showsPreviews && via === 'digit') {
      cardRef.current
        ?.querySelectorAll<HTMLButtonElement>('[data-native-chat-question-option]')
        [optionIndex]?.focus()
    }
    // Enter on a chosen single-select row does what the footer says (Next/Submit), never deselects.
    if (cur.includes(optionIndex) && (showsPreviews || (via === 'enter' && !q.multiSelect))) {
      if (via === 'enter') {
        confirm(true)
      }
      return
    }
    const picked = !cur.includes(optionIndex)
    const chosen = toggleAskOption(cur, optionIndex, q.multiSelect)
    const next = selections.map((s, i) => (i === index ? chosen : s))
    setSelections(next)
    autoAdvance.cancel()
    if (picked && !q.multiSelect && !showsPreviews) {
      autoAdvance.schedule(() => advanceOrSubmit(next, otherText))
    }
  }

  // The rest of a double-click must not answer the question its first click advanced to.
  const clickOption = (optionIndex: number, repeatClick: boolean): void => {
    if (repeatClick && clickedStepRef.current !== index) {
      return
    }
    clickedStepRef.current = index
    pickOption(optionIndex)
  }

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
    steppedRef.current = true
    autoAdvance.cancel()
    noteStepFocus()
    setIndex(Math.max(0, Math.min(questionIndex, total - 1)))
  }
  useNativeChatQuestionKeys(
    cardRef,
    isSubmitting ? 'none' : shouldFocus ? 'pane' : takesFocusedKeys ? 'card' : 'none',
    q.options.length,
    (optionIndex, event) => accepts(event) && pickOption(optionIndex, 'digit'),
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
      inputRef={answerRef}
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
        className={cn(inlineAnswerSubmit ? 'mb-1 basis-full px-2' : 'mx-5 mt-2')}
        files={attachments.list(index)}
        hostEnvironmentId={attachments.hostEnvironmentId}
        onRemove={
          isSubmitting
            ? undefined
            : (id) => {
                attachments.remove(id)
                answerRef.current?.focus({ preventScroll: true })
              }
        }
      />
    ) : null

  return (
    <div
      ref={cardRef}
      onClickCapture={(event) => {
        if (event.target instanceof Element && event.target.closest('[data-answers-request]')) {
          refuseUnread(event)
        }
      }}
      onKeyDownCapture={(event) => {
        const addsLine = event.shiftKey || event.altKey || event.nativeEvent.isComposing
        // Enter on any other button is a click, seen above.
        const onButton =
          event.target instanceof Element &&
          event.target.closest('button:not([data-native-chat-question-option])')
        if (event.key === 'Enter' && !addsLine && !onButton) {
          refuseUnread(event)
        }
      }}
      data-native-chat-prompt-card-focus={shouldFocus || undefined}
      data-native-chat-question-card
      data-native-chat-question-takes-keys={takesFocusedKeys || undefined}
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
              className="native-chat-question-card-scroll scrollbar-sleek relative flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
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
                  <div
                    // Two choices stay in view to compare before the transcript keeps its larger share.
                    data-native-chat-dock-floor-items={2}
                    className="native-chat-question-card-options min-h-0 shrink-0 overflow-visible px-3 pb-0.5"
                  >
                    <div data-native-chat-dock-content className="flex flex-col gap-0.5">
                      {q.options.map((opt, i) => (
                        <NativeChatQuestionOption
                          key={`${i}:${opt.label}`}
                          badge={i < 9 ? String(i + 1) : undefined}
                          multiSelect={q.multiSelect}
                          label={opt.label}
                          description={opt.description}
                          preview={opt.preview}
                          selected={(selections[index] ?? []).includes(i)}
                          disabled={isSubmitting}
                          accepts={(event) => {
                            const accepted = accepts(event)
                            if (!accepted) {
                              clickedStepRef.current = index
                            }
                            return accepted
                          }}
                          onSelect={(repeatClick) => clickOption(i, repeatClick)}
                          onEnter={() => pickOption(i, 'enter')}
                        />
                      ))}
                    </div>
                  </div>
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
                tone={confirmLabel === 'skip' ? 'quiet' : outlinedConfirm ? 'outline' : 'primary'}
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
