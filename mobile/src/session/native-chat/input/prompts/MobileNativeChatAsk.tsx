import { useEffect, useState, type ReactNode } from 'react'
import { Keyboard, ScrollView, Text, View } from 'react-native'
import { MessageCircleQuestion } from 'lucide-react-native'
import type {
  NativeChatAnswerSendHooks,
  NativeChatAnswerSource,
  AskAnswerSelection
} from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-answer'
import type { AskPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import type { AgentJournalFreeTextInput } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import {
  askAcceptsEmptyAnswer,
  askConfirmAction,
  askConfirmLabel,
  askTypedText,
  askUnansweredRequired,
  toggleAskOption
} from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-card-rules'
import { triggerSelection } from '../../../../platform/haptics/haptics'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MessageBox } from '../../../../components/composer-input/MessageBox'
import {
  MobileNativeChatPromptCardNotNow,
  MobileNativeChatPromptCardSend,
  MobileNativeChatPromptCardTitle
} from './MobileNativeChatPromptCardTitle'
import { ListGroup } from '../../../../components/list/ListGroup'
import { MobileNativeChatQuestionText } from '../../transcript/message-content/MobileNativeChatQuestionText'
import {
  useMobileNativeChatAskAnswers,
  type MobileNativeChatAskDrafts
} from './use-mobile-native-chat-ask-answers'
import { MobileNativeChatAskOptionRow } from './MobileNativeChatAskOptionRow'
import { MobileNativeChatAskCompact } from './MobileNativeChatAskCompact'
import { MobileNativeChatAskTabs } from './MobileNativeChatAskTabs'
import { MobileNativeChatOptionPreviewSheet } from '../session-options/MobileNativeChatOptionPreviewSheet'
import {
  mobileNativeChatAskStylesSheet as stylesSheet,
  PROMPT_CARD_TEXT_INSET,
  TITLE_GLYPH_SIZE
} from './MobileNativeChatAsk.styles'
import { useMobileNativeChatReplyScroll } from './use-mobile-native-chat-reply-scroll'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileNativeChatAskHold } from './use-mobile-native-chat-ask-hold'
import type { MobileNativeChatAskFiles } from './use-mobile-native-chat-ask-attachments'
import { useMobileNativeChatHiddenCharacters } from '../../composer/hidden-characters/use-mobile-native-chat-hidden-characters'
import { hiddenCharacterRemovalNotice } from '../../../../../../src/shared/text/prompt-hidden-characters'

/** How much of the card shows: low, the question's first line and its options' names; mid, the card;
 *  high, the card under its context, every option's hint whole. */
export type MobileNativeChatAskSheetHeight = 'low' | 'mid' | 'high'

type Props = {
  prompt: AskPrompt
  /** The card as a sheet with a grabber over it, which an item's page docks; chat's card has none. */
  sheet?: { height: MobileNativeChatAskSheetHeight; handle: ReactNode; context?: ReactNode }
  /** The reader's chat text size, as a factor on the question and the options; 1 by default. */
  textScale?: number
  answerSendSource?: NativeChatAnswerSource
  answerPending?: boolean
  // Use option indices so Claude’s selector can navigate without pasting labels.
  onAnswer: (
    selections: AskAnswerSelection[],
    hooks?: NativeChatAnswerSendHooks
  ) => Promise<boolean>
  onCancel?: () => Promise<boolean>
  // Collapse writes nothing to the agent.
  onCollapse?: () => void
  /** Per question; structured prompts hide "Other…" where the provider takes no free text. */
  allowOther?: readonly boolean[]
  freeTextInputs?: readonly (AgentJournalFreeTextInput | undefined)[]
  /** Why the last answer didn't go, in the footer between Cancel and Send. */
  notice?: string | null
  /** Each question's identity: when the prompt drops one (answered elsewhere), the rest keep their picks. */
  questionKeys?: readonly string[]
  /** Unsent picks and typed words kept by question key, so a card that closes opens with them. */
  drafts?: MobileNativeChatAskDrafts
  /** How many lines the answer box opens at and grows to; 3 and 7 by default. */
  answerLines?: { min: number; max: number }
  /** False while the card is hidden/collapsed so a free-text box never steals focus mid-typing. */
  autoFocus?: boolean
  /** Where files on a typed answer upload; absent where the host takes none on an answer. */
  files?: MobileNativeChatAskFiles | null
  onStepChange?: (index: number) => void
}

// Sentinel index for the free-text "Other…" row (never a real option index).
const OTHER = -1

export function MobileNativeChatAsk({
  prompt,
  sheet,
  textScale = 1,
  answerPending = false,
  answerSendSource,
  onAnswer,
  onCancel,
  onCollapse,
  allowOther,
  freeTextInputs,
  notice,
  questionKeys,
  drafts,
  answerLines,
  autoFocus = true,
  files: askFiles = null,
  onStepChange
}: Props): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { scrollRef, inputRef, revealReply, onViewportLayout } = useMobileNativeChatReplyScroll()
  const [index, setIndex] = useState(0)
  const [viewedOption, setViewedOption] = useState<number | null>(null)
  // Which footer control started the in-flight operation, so its busy state lands there.
  const [busyControl, setBusyControl] = useState<'confirm' | 'cancel'>('confirm')
  const [[selections, setSelections], [otherText, setOtherText], { setPicks, setOther, seeds }] =
    useMobileNativeChatAskAnswers(prompt, freeTextInputs, questionKeys, drafts)
  // Pasted or dropped answer text loses hidden characters as the composer's does, with its warning.
  const hidden = useMobileNativeChatHiddenCharacters(String(index), otherText[index] ?? '')
  const {
    held,
    sending,
    requestOut,
    answer: answerHeld,
    cancel: cancelHeld
  } = useMobileNativeChatAskHold(answerSendSource)
  useEffect(() => onStepChange?.(index), [index, onStepChange])
  const busy = (): boolean => requestOut() || held || answerPending
  const submitting = held || answerPending
  const cancelBusy = busyControl === 'cancel' && held
  const confirmBusy = submitting && !cancelBusy
  const [shownKeys, setShownKeys] = useState(questionKeys)
  // Counts lines answered elsewhere while on screen: the line that takes over opens as showStep opens it.
  const [stepsGone, setStepsGone] = useState(0)
  useEffect(() => {
    if (stepsGone > 0) {
      inputRef.current?.blur()
      scrollRef.current?.scrollTo({ y: 0, animated: false })
    }
  }, [stepsGone, inputRef, scrollRef])
  if (questionKeys && shownKeys && questionKeys.join('\n') !== shownKeys.join('\n')) {
    const carry = <T,>(values: readonly T[], fill: (qi: number) => T): T[] =>
      questionKeys.map((key, qi) => {
        const at = shownKeys.indexOf(key)
        return at === -1 ? fill(qi) : values[at]!
      })
    setShownKeys(questionKeys)
    setSelections(carry(selections, (qi) => [...(seeds[qi]?.picks ?? [])]))
    setOtherText(carry(otherText, (qi) => seeds[qi]?.other ?? ''))
    const at = questionKeys.indexOf(shownKeys[index]!)
    setIndex(Math.max(0, at))
    if (at === -1) {
      setStepsGone((count) => count + 1)
    }
    setViewedOption(null)
    // React renders again at once with the carried state; this pass's lines no longer match it.
    return null
  }
  // Open each step at its question and end the last step's edit, so no typing lands out of view.
  const showStep = (next: (current: number) => number): void => {
    setViewedOption(null)
    inputRef.current?.blur()
    scrollRef.current?.scrollTo({ y: 0, animated: false })
    setIndex(next)
  }

  // A question with no options is answered by typing alone.
  const typesOnly = (qi: number): boolean =>
    allowOther?.[qi] !== false && prompt.questions[qi]?.options.length === 0
  const acceptsEmpty = (qi: number): boolean =>
    askAcceptsEmptyAnswer(prompt.questions[qi], freeTextInputs?.[qi])

  // Tapping an option only selects it on mobile; Next/Send commits so a stray tap never answers.
  const toggle = (qi: number, optIndex: number, multi: boolean, choosing = false): void => {
    // Block same-frame taps before disabled state renders.
    if (busy()) {
      return
    }
    const cur = selections[qi] ?? []
    // A single-select's choice tapped again stays chosen; only multi-select untoggles.
    if (!multi && cur.includes(optIndex)) {
      return
    }
    const next = selections.map((s, i) =>
      i === qi ? toggleAskOption(cur, optIndex, multi, choosing) : s
    )
    setPicks(qi, next)
  }

  // Pass the new selection explicitly because setState has not committed it yet.
  const selectionFor = (qi: number, sel = selections): AskAnswerSelection => {
    const picked = (sel[qi] ?? []).filter((i) => i !== OTHER)
    const typed = typesOnly(qi) || (sel[qi] ?? []).includes(OTHER)
    const other = typed ? askTypedText(otherText[qi] ?? '', freeTextInputs?.[qi]) : ''
    const files = takesFiles(qi) ? (askFiles?.pathsFor(qi) ?? []) : []
    return {
      indices: picked,
      ...(other || acceptsEmpty(qi) ? { other } : {}),
      ...(files.length > 0 ? { attachments: files } : {})
    }
  }

  const isAnswered = (qi: number, sel = selections): boolean => {
    const answer = selectionFor(qi, sel)
    return (
      answer.indices.length > 0 ||
      (answer.other ?? '').length > 0 ||
      (answer.attachments?.length ?? 0) > 0 ||
      acceptsEmpty(qi)
    )
  }

  const total = prompt.questions.length
  const isLast = index === total - 1
  const anyAnswered = (sel = selections) => prompt.questions.some((_, i) => isAnswered(i, sel))

  const submit = async (sel: number[][]): Promise<void> => {
    if (!anyAnswered(sel) || busy() || askFiles?.uploadingAnywhere()) {
      return
    }
    setBusyControl('confirm')
    triggerSelection()
    await answerHeld(async (hooks) => {
      const accepted = await onAnswer(
        prompt.questions.map((_, i) => selectionFor(i, sel)),
        hooks
      )
      if (accepted) {
        askFiles?.clear()
      }
      return accepted
    })
  }
  // Files ride the typed answer, unless the agent checks that text against a type.
  function takesFiles(qi: number): boolean {
    return allowOther?.[qi] !== false && !freeTextInputs?.[qi]?.typedValue
  }

  const advance = async (sel = selections): Promise<void> => {
    const unanswered = askUnansweredRequired(prompt.questions, (i) => isAnswered(i, sel))
    await (isLast && unanswered === -1
      ? submit(sel)
      : Promise.resolve(showStep((i) => (isLast ? unanswered : Math.min(i + 1, total - 1)))))
  }

  const cancel = async (control: 'confirm' | 'cancel'): Promise<void> => {
    if (!requestOut() && onCancel) {
      setBusyControl(control)
      triggerSelection()
      await cancelHeld(async () => {
        const accepted = await onCancel()
        if (accepted) {
          askFiles?.clear()
        }
        return accepted
      })
    }
  }

  const collapse =
    onCollapse &&
    ((): void => {
      Keyboard.dismiss()
      onCollapse()
    })

  // Send and Return only move on: leaving is Cancel's, so an empty Return never cancels.
  const confirm = (): void => {
    if (askConfirmAction({ isLast, anyAnswered: anyAnswered(), waitsForAnswer }) === 'proceed') {
      void advance()
    }
  }

  const q = prompt.questions[index]!
  const otherAllowed = allowOther?.[index] !== false
  const otherSelected = (selections[index] ?? []).includes(OTHER)
  const freeTextInput = freeTextInputs?.[index]
  const currentAnswered = isAnswered(index)
  // A required question offers Next or Submit, never Skip, and waits until it is answered.
  const waitsForAnswer = q.required === true && !currentAnswered
  const unansweredRequired = askUnansweredRequired(prompt.questions, (i) => isAnswered(i))
  const confirmLabel = askConfirmLabel(
    currentAnswered || waitsForAnswer,
    isLast,
    anyAnswered(),
    unansweredRequired !== -1 && unansweredRequired !== index
  )
  const confirmSkips = confirmLabel === 'skip'
  // The last step with nothing picked: Not now leaves, so Send waits for an answer instead of skipping.
  const skips = confirmSkips && !isLast
  const confirmBlocked =
    askConfirmAction({ isLast, anyAnswered: anyAnswered(), waitsForAnswer }) === 'stay'

  const send = (
    <MobileNativeChatPromptCardSend
      label={
        (confirmSkips && isLast) || confirmLabel === 'submit'
          ? t('chat.ask.send', 'Send')
          : confirmLabel === 'next'
            ? t('chat.ask.next', 'Next')
            : t('chat.ask.skip', 'Skip')
      }
      pending={confirmBusy}
      disabled={
        submitting || confirmBlocked || (confirmSkips && isLast) || askFiles?.uploading === true
      }
      onPress={confirm}
      skips={skips}
      alone={!(onCancel || collapse)}
    />
  )
  // Low lists the options alone; a question answered only by typing keeps the card.
  const compact = sheet?.height === 'low' && q.options.length > 0
  const progress = total > 1 ? `${index + 1}/${total}` : null

  return (
    <View style={styles.card}>
      {sheet ? <View style={total > 1 && !compact ? styles.tabsGap : styles.handleGap} /> : null}
      {compact ? (
        <MobileNativeChatAskCompact
          question={q}
          selected={selections[index] ?? []}
          disabled={submitting}
          onToggle={(optIndex) => toggle(index, optIndex, q.multiSelect)}
          send={send}
          progress={progress}
          textScale={textScale}
        />
      ) : null}
      {!compact && total > 1 ? (
        <MobileNativeChatAskTabs
          questions={prompt.questions}
          index={index}
          answered={(i) => isAnswered(i)}
          disabled={submitting}
          onPick={(i) => showStep(() => i)}
        />
      ) : null}

      <ScrollView
        ref={scrollRef}
        onLayout={onViewportLayout}
        style={[styles.scroll, compact && styles.hidden]}
        keyboardShouldPersistTaps="always"
      >
        {sheet?.height === 'high' ? sheet.context : null}
        <MobileNativeChatPromptCardTitle
          icon={
            <MessageCircleQuestion
              size={TITLE_GLYPH_SIZE}
              color={colors.agentQuestion}
              strokeWidth={2}
            />
          }
        >
          <MobileNativeChatQuestionText title textScale={textScale} content={q.question} />
        </MobileNativeChatPromptCardTitle>
        {q.options.length > 0 || (otherAllowed && !typesOnly(index)) ? (
          <ListGroup style={styles.group} separatorInset={PROMPT_CARD_TEXT_INSET}>
            {q.options.map((opt, optIndex) => (
              <MobileNativeChatAskOptionRow
                key={`${optIndex}:${opt.label}`}
                label={opt.label}
                recommended={opt.recommended}
                description={opt.description}
                preview={opt.preview}
                onPreview={() => {
                  inputRef.current?.blur()
                  Keyboard.dismiss()
                  setViewedOption(optIndex)
                }}
                selected={(selections[index] ?? []).includes(optIndex)}
                multi={q.multiSelect}
                disabled={submitting}
                onPress={() => toggle(index, optIndex, q.multiSelect)}
                textScale={textScale}
                fullDescription={sheet?.height === 'high'}
              />
            ))}
            {otherAllowed && !typesOnly(index) ? (
              <MobileNativeChatAskOptionRow
                key="other"
                label={t('chat.ask.other', 'Other…')}
                selected={otherSelected}
                multi={q.multiSelect}
                disabled={submitting}
                onPress={() => toggle(index, OTHER, q.multiSelect)}
                textScale={textScale}
              />
            ) : null}
          </ListGroup>
        ) : null}
        {otherSelected || typesOnly(index) ? (
          <MessageBox
            inputRef={inputRef}
            onFocus={revealReply}
            style={styles.other}
            value={otherText[index] ?? ''}
            onChangeText={(v) => setOther(index, hidden.stripEdit(otherText[index] ?? '', v))}
            placeholder={
              freeTextInput?.placeholder ?? t('chat.ask.answerPlaceholder', 'Type your answer')
            }
            // A declared input (Pi's `input`) is one line unless it asks for more, as on desktop.
            multiline={freeTextInput ? freeTextInput.multiline === true : true}
            lines={answerLines}
            onSubmitEditing={confirm}
            autoFocus={autoFocus}
            leading={askFiles && takesFiles(index) ? askFiles.button(submitting) : undefined}
          />
        ) : null}
        {askFiles?.strip(submitting)}
      </ScrollView>

      <View style={[styles.footer, compact && styles.hidden]}>
        <MobileNativeChatPromptCardNotNow
          // Folding writes nothing; a card that can't fold declines instead.
          onFold={collapse}
          onCancel={onCancel ? () => void cancel('cancel') : undefined}
          // An async question's cancel only skips it; any other ends the turn.
          cancelStops={!prompt.replyAsMessage}
          pending={cancelBusy}
          disabled={sending}
        />
        {(notice ?? askFiles?.notice ?? hidden.removal) ? (
          <Text style={styles.notice} accessibilityRole="alert">
            {notice ?? askFiles?.notice ?? hiddenCharacterRemovalNotice(hidden.removal!, t)}
          </Text>
        ) : progress ? (
          <Text style={styles.progress}>{progress}</Text>
        ) : null}
        {compact ? null : send}
      </View>
      {sheet?.handle}
      <MobileNativeChatOptionPreviewSheet
        options={q.options}
        viewedIndex={viewedOption}
        selected={selections[index] ?? []}
        disabled={submitting}
        onView={setViewedOption}
        onClose={() => setViewedOption(null)}
        onChoose={(optionIndex) => {
          setViewedOption(null)
          toggle(index, optionIndex, q.multiSelect, true)
        }}
      />
    </View>
  )
}
