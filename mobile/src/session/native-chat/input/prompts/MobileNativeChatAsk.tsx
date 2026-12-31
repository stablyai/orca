import { useEffect, useState } from 'react'
import { Keyboard, ScrollView, Text, View } from 'react-native'
import { Check } from 'lucide-react-native'
import type {
  NativeChatAnswerSendHooks,
  NativeChatAnswerSource,
  AskAnswerSelection
} from '#shared/native-chat/input/questions/native-chat-ask-answer'
import type { AskPrompt } from '#shared/native-chat/input/questions/native-chat-ask-types'
import type { AgentJournalFreeTextInput } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  askAcceptsEmptyAnswer,
  askConfirmAction,
  askConfirmLabel,
  askTypedText,
  askUnansweredRequired,
  toggleAskOption
} from '#shared/native-chat/input/questions/native-chat-ask-card-rules'
import { useResponsiveLayout } from '../../../../layout/responsive-layout'
import { triggerSelection } from '../../../../platform/haptics/haptics'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  MobileNativeChatPromptCardNotNow,
  MobileNativeChatPromptCardSend,
  MobileNativeChatPromptCardTitle
} from './MobileNativeChatPromptCardTitle'
import { ReadFirst } from '../../../../components/bottom-drawer/ReadFirst'
import { useReadBeforePress } from '../../../../components/bottom-drawer/second-tap-guard'
import { MobileSegmentedControl } from '../../../../components/controls/MobileSegmentedControl'
import { ListGroup } from '../../../../components/list/ListGroup'
import { MobileNativeChatQuestionText } from '../../transcript/message-content/MobileNativeChatQuestionText'
import {
  ASK_OTHER_PICK,
  useMobileNativeChatAskAnswers,
  type MobileNativeChatAskDrafts
} from './use-mobile-native-chat-ask-answers'
import { MobileNativeChatAskOptionRow } from './MobileNativeChatAskOptionRow'
import { MobileNativeChatOptionPreviewSheet } from '../session-options/MobileNativeChatOptionPreviewSheet'
import {
  mobileNativeChatAskStylesSheet as stylesSheet,
  PROMPT_CARD_TEXT_INSET
} from './MobileNativeChatAsk.styles'
import { useMobileNativeChatReplyScroll } from './use-mobile-native-chat-reply-scroll'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileNativeChatAskHold } from './use-mobile-native-chat-ask-hold'
import type { MobileNativeChatAskFiles } from './use-mobile-native-chat-ask-attachments'
import { useMobileNativeChatHiddenCharacters } from '../../composer/hidden-characters/use-mobile-native-chat-hidden-characters'
import { hiddenCharacterRemovalNotice } from '#shared/text/prompt-hidden-characters'
import { AskOtherInput, isAskMicLive, type AskDictation } from './MobileNativeChatAskOtherInput'

type Props = {
  prompt: AskPrompt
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
  /** Why no answer can go now, said there too: Send rests, while picks and words still go in. */
  offline?: string | null
  /** Each question's identity: when the prompt drops one (answered elsewhere), the rest keep their picks. */
  questionKeys?: readonly string[]
  /** Unsent picks and typed words kept by question key, so a card that closes opens with them. */
  drafts?: MobileNativeChatAskDrafts
  /** How many lines the answer box opens at and grows to; 3 and 7 by default. */
  answerLines?: { min: number; max: number }
  /** The last step returns to a question neither answered nor passed with Skip, as it does to a required one. */
  returnsToMissed?: boolean
  /** False while the card is hidden/collapsed so a free-text box never steals focus mid-typing. */
  autoFocus?: boolean
  /** Where files on a typed answer upload; absent where the host takes none on an answer. */
  files?: MobileNativeChatAskFiles | null
  /** Optional voice dictation for the free-text / "Other…" input. */
  dictation?: AskDictation | null
  onStepChange?: (index: number) => void
  /** Footer text by answered count, instead of the step position, where Send closes open questions. */
  progressLabel?: (answered: number, total: number) => string
}

export function MobileNativeChatAsk({
  prompt,
  answerPending = false,
  answerSendSource,
  onAnswer,
  onCancel,
  onCollapse,
  allowOther,
  freeTextInputs,
  notice,
  offline,
  questionKeys,
  drafts,
  answerLines,
  returnsToMissed = false,
  autoFocus = true,
  files: askFiles = null,
  dictation: askDictation = null,
  onStepChange,
  progressLabel
}: Props): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const { isLandscapePhone } = useResponsiveLayout()
  const t = useMobileTranslation()
  const micLive = isAskMicLive(askDictation)
  const [index, setIndex] = useState(() => drafts?.step ?? 0)
  const questionKey = questionKeys?.[index] ?? String(index)
  const { scrollRef, inputRef, revealReply, scrollProps, questionPin } =
    useMobileNativeChatReplyScroll(askDictation?.activeQuestionKey === questionKey)
  // One answered elsewhere can turn Next into Send under a finger, so the count is part of what shows.
  const wasRead = useReadBeforePress(`${questionKey}/${prompt.questions.length}`)
  const [viewedOption, setViewedOption] = useState<number | null>(null)
  const [skippedKeys, setSkippedKeys] = useState<readonly string[]>([])
  // Which footer control started the in-flight operation, so its busy state lands there.
  const [busyControl, setBusyControl] = useState<'confirm' | 'cancel'>('confirm')
  const [[selections, setSelections], [otherText, setOtherText], answers] =
    useMobileNativeChatAskAnswers(prompt, freeTextInputs, questionKeys, drafts)
  // Pasted or dropped answer text loses hidden characters as the composer's does, with its warning.
  const hidden = useMobileNativeChatHiddenCharacters(String(index), otherText[index] ?? '')
  const hold = useMobileNativeChatAskHold(answerSendSource)
  useEffect(() => onStepChange?.(index), [index, onStepChange])
  const busy = (): boolean => hold.requestOut() || hold.held || answerPending
  const submitting = hold.held || answerPending
  const cancelBusy = busyControl === 'cancel' && hold.held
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
    setSelections(carry(selections, (qi) => [...(answers.seeds[qi]?.picks ?? [])]))
    setOtherText(carry(otherText, (qi) => answers.seeds[qi]?.other ?? ''))
    const at = questionKeys.indexOf(shownKeys[index]!)
    setIndex(Math.max(0, at))
    setStepsGone((count) => (at === -1 ? count + 1 : count))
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
    drafts?.onStep?.(next(index))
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
    answers.setPicks(qi, next)
  }

  // Pass the new selection explicitly because setState has not committed it yet.
  const selectionFor = (qi: number, sel = selections): AskAnswerSelection => {
    const picked = (sel[qi] ?? []).filter((i) => i !== ASK_OTHER_PICK)
    const typed = typesOnly(qi) || (sel[qi] ?? []).includes(ASK_OTHER_PICK)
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
  const answerCount = (s = selections) => prompt.questions.filter((_, i) => isAnswered(i, s)).length

  const submit = async (sel: number[][]): Promise<void> => {
    if (
      !wasRead() ||
      answerCount(sel) === 0 ||
      busy() ||
      offline ||
      askFiles?.uploadingAnywhere()
    ) {
      return
    }
    setBusyControl('confirm')
    triggerSelection()
    await hold.answer(async (hooks) => {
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

  // Sending from the last step is the choice to leave that one blank: it has no Skip of its own.
  const missed = (qi: number): boolean =>
    returnsToMissed && qi !== total - 1 && !skippedKeys.includes(questionKeys?.[qi] ?? String(qi))
  const returnStep = (sel = selections): number =>
    askUnansweredRequired(
      prompt.questions.map((question, qi) => (missed(qi) ? { required: true } : question)),
      (qi) => isAnswered(qi, sel)
    )

  const advance = async (sel = selections): Promise<void> => {
    const unanswered = returnStep(sel)
    await (isLast && unanswered === -1
      ? submit(sel)
      : Promise.resolve(showStep((i) => (isLast ? unanswered : Math.min(i + 1, total - 1)))))
  }

  const cancel = async (control: 'confirm' | 'cancel'): Promise<void> => {
    if (!hold.requestOut() && onCancel && wasRead()) {
      setBusyControl(control)
      triggerSelection()
      await hold.cancel(async () => {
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

  const q = prompt.questions[index]!
  const otherAllowed = allowOther?.[index] !== false
  const otherSelected = (selections[index] ?? []).includes(ASK_OTHER_PICK)
  const currentAnswered = isAnswered(index)
  // A required question offers Next or Submit, never Skip, and waits until it is answered.
  const waitsForAnswer = q.required === true && !currentAnswered
  const unansweredRequired = returnStep()
  const confirmLabel = askConfirmLabel(
    currentAnswered || waitsForAnswer,
    isLast,
    answerCount() > 0,
    unansweredRequired !== -1 && unansweredRequired !== index
  )
  const confirmSkips = confirmLabel === 'skip'
  // The last step with nothing picked: Not now leaves, so Send waits for an answer instead of skipping.
  const skips = confirmSkips && !isLast
  const confirmBlocked =
    askConfirmAction({ isLast, anyAnswered: answerCount() > 0, waitsForAnswer }) === 'stay'
  const sendBlocked =
    submitting ||
    confirmBlocked ||
    (offline && confirmLabel === 'submit') ||
    (confirmSkips && isLast) ||
    askFiles?.uploading === true ||
    micLive
  // Send and Return only move on: leaving is Cancel's, so an empty Return never cancels.
  const confirm = (): void => {
    if (!micLive && !confirmBlocked) {
      if (skips && missed(index)) {
        // A slow double tap on Next lands on the Skip of the question it just opened.
        if (!wasRead()) {
          return
        }
        setSkippedKeys([...skippedKeys, questionKey])
      }
      void advance()
    }
  }

  const tabs =
    total > 1 ? (
      <MobileSegmentedControl
        tabs
        scrollWhenCrowded
        style={[styles.tabs, isLandscapePhone && styles.tabsInScroll]}
        disabled={submitting || micLive}
        selected={String(index)}
        onSelect={(step) => showStep(() => Number(step))}
        segments={prompt.questions.map((qq, i) => ({
          value: String(i),
          label: qq.header || t('chat.ask.step', 'Step {{step}}', { step: i + 1 }),
          trailing: isAnswered(i) ? (
            <Check size={12} color={colors.statusGreen} strokeWidth={3} />
          ) : undefined
        }))}
      />
    ) : null
  return (
    <View style={styles.card}>
      {isLandscapePhone ? null : tabs}
      <ScrollView {...scrollProps} style={styles.scroll} keyboardShouldPersistTaps="always">
        {/* A phone on its side has room for the question or the tabs over it, not both. */}
        {isLandscapePhone ? tabs : null}
        <MobileNativeChatPromptCardTitle
          pin={questionPin}
          onFold={collapse}
          onCancel={prompt.replyAsMessage && onCancel && (() => void cancel('cancel'))}
          foldDisabled={hold.sending}
        >
          <MobileNativeChatQuestionText title content={q.question} />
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
                disabled={submitting || micLive}
                onPress={() => toggle(index, optIndex, q.multiSelect)}
              />
            ))}
            {otherAllowed && !typesOnly(index) ? (
              <MobileNativeChatAskOptionRow
                key="other"
                label={t('chat.ask.other', 'Other…')}
                selected={otherSelected}
                multi={q.multiSelect}
                disabled={submitting || micLive}
                onPress={() => toggle(index, ASK_OTHER_PICK, q.multiSelect)}
              />
            ) : null}
          </ListGroup>
        ) : null}
        {otherSelected || typesOnly(index) ? (
          <AskOtherInput
            inputRef={inputRef}
            style={styles.other}
            value={otherText[index] ?? ''}
            index={index}
            questionKey={questionKey}
            freeTextInput={freeTextInputs?.[index]}
            answerLines={answerLines}
            autoFocus={autoFocus}
            submitting={submitting}
            attachButton={askFiles && takesFiles(index) ? askFiles.button(submitting) : null}
            dictation={askDictation}
            onFocus={revealReply}
            onSubmitEditing={confirm}
            stripEdit={hidden.stripEdit}
            setOther={answers.setOther}
            setOtherByKey={answers.setOtherByKey}
          />
        ) : null}
        {askFiles?.strip(submitting)}
      </ScrollView>

      <ReadFirst style={styles.footer}>
        <View style={styles.footerStart}>
          <MobileNativeChatPromptCardNotNow
            // Folding writes nothing; a card that can't fold declines instead.
            onFold={collapse}
            onCancel={onCancel ? () => void cancel('cancel') : undefined}
            pending={cancelBusy}
            disabled={hold.sending}
          />
          {(notice ?? askFiles?.notice ?? hidden.removal) ? (
            <Text style={[styles.notice, styles.footerWords]} accessibilityRole="alert">
              {notice ?? askFiles?.notice ?? hiddenCharacterRemovalNotice(hidden.removal!, t)}
            </Text>
          ) : offline ? (
            <Text style={[styles.progress, styles.footerWords]}>{offline}</Text>
          ) : total > 1 ? (
            <Text style={[styles.progress, styles.footerWords]}>
              {progressLabel?.(answerCount(), total) ?? `${index + 1}/${total}`}
            </Text>
          ) : null}
        </View>
        <MobileNativeChatPromptCardSend
          label={
            (confirmSkips && isLast) || confirmLabel === 'submit'
              ? t('chat.ask.send', 'Send')
              : confirmLabel === 'next'
                ? t('chat.ask.next', 'Next')
                : t('chat.ask.skip', 'Skip')
          }
          pending={confirmBusy}
          disabled={sendBlocked}
          onPress={confirm}
          skips={skips}
          alone={!(onCancel || collapse)}
        />
      </ReadFirst>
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
