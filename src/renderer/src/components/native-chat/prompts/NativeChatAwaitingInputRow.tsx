import { NativeChatQuestionText } from './NativeChatQuestionText'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  NATIVE_CHAT_ASK_ROW_COPY,
  type NativeChatAskRowSubject
} from '../../../../../shared/native-chat/input/questions/native-chat-ask-row'
import { useNativeChatDisclosure } from '../messages/disclosure/native-chat-disclosure-store'
import { NativeChatTimelineRightSlot } from '../messages/events/native-chat-timeline-row'
import { NativeChatToolRunIcon } from '../tools/lines/NativeChatToolIcon'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import { handlePulseAnimationStart } from '@/components/ui/shared-animation-clock'

const ROW_CLASS_NAME =
  'flex min-h-6 w-full items-center gap-1.5 py-0.5 text-left text-sm leading-relaxed text-chat-foreground-faint'

/** Animate only the waiting label; disclose full questions outside the toggle so settled prompt text remains selectable and copyable. */
export function NativeChatAwaitingInputRow({
  subject,
  pending,
  disclosureKey,
  listsQuestions = true,
  renderAnswers,
  headline
}: {
  /** Null when the payload named no question; the label carries the row alone. */
  subject: NativeChatAskRowSubject | null
  /** Still waiting on an answer; a settled prompt reports what was asked. */
  pending: boolean
  /** Identity the opened question is remembered under while the row is unmounted. */
  disclosureKey?: string
  /** False when the caller already shows each question of a grouped prompt in full. */
  listsQuestions?: boolean
  /** A resolved card pairs each question with its answer and discloses the choices in place. */
  renderAnswers?: (expanded: boolean) => React.ReactNode
  /** The collapsed line's words when they differ from the question (an item's Markdown question in
   *  plain words); opening the row still shows the question in full. */
  headline?: string
}): React.JSX.Element {
  const t = useTranslate()
  // Separate group and question keys because a pending Codex group becomes individual rows when answered.
  const { open, setOpen } = useNativeChatDisclosure(
    disclosureKey !== undefined && subject?.kind === 'questions'
      ? `${disclosureKey}:questions`
      : disclosureKey,
    false
  )
  const question = subject?.kind === 'question' ? subject.text : null
  const questions = subject?.kind === 'questions' && listsQuestions ? subject.questions : null
  const toggles = questions !== null || question !== null || renderAnswers !== undefined
  // With nothing to name, the label must read as a whole phrase, not end on a colon.
  const label = !pending
    ? t('components.native-chat.ask.asked', NATIVE_CHAT_ASK_ROW_COPY.asked)
    : subject === null
      ? t('components.native-chat.ask.awaitingUnnamed', NATIVE_CHAT_ASK_ROW_COPY.awaitingUnnamed)
      : t('components.native-chat.ask.awaiting', NATIVE_CHAT_ASK_ROW_COPY.awaiting)
  const text =
    subject === null
      ? null
      : subject.kind === 'question'
        ? subject.text
        : t('components.native-chat.ask.questionCount', '{{count}} questions', {
            count: subject.questions.length,
            defaultValue_one: '{{count}} question'
          })
  const header = (
    <>
      <NativeChatToolRunIcon
        iconName="message-square-more"
        className="text-chat-foreground-faint"
      />
      <span
        ref={pending ? observeOffscreenAnimation : undefined}
        onAnimationStart={pending ? handlePulseAnimationStart : undefined}
        className={cn('shrink-0', pending && 'agent-working-pulse agent-working-pulse-label')}
      >
        {label}
      </span>
      {question !== null && toggles && open ? null : (
        <span className="min-w-0 truncate text-chat-foreground">{headline ?? text}</span>
      )}
      {toggles ? (
        <NativeChatTimelineRightSlot kind="chevron" open={open} className="ms-0 size-3.5" />
      ) : null}
    </>
  )

  return (
    <div
      data-native-chat-ask-row={pending ? 'awaiting' : 'asked'}
      aria-live={pending ? 'polite' : undefined}
    >
      {toggles ? (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className={cn(
            ROW_CLASS_NAME,
            'group/timeline-row rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
          )}
          aria-expanded={open}
        >
          {header}
        </button>
      ) : (
        <div className={ROW_CLASS_NAME}>{header}</div>
      )}
      {toggles && open && question !== null ? (
        // Indented to the label, past the icon slot and its gap.
        <NativeChatQuestionText
          content={question}
          className="break-words pl-5.5 text-sm leading-relaxed text-chat-foreground"
        />
      ) : null}
      {open && questions !== null ? (
        // Numbers hang in the icon slot so each question starts under the label.
        <ol className="list-decimal space-y-1 pl-5.5 text-sm leading-relaxed text-chat-foreground marker:text-chat-foreground-faint">
          {questions.map((entry) => (
            <li key={entry} className="break-words">
              <NativeChatQuestionText content={entry} />
            </li>
          ))}
        </ol>
      ) : null}
      {renderAnswers?.(open)}
    </div>
  )
}
