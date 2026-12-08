import { useContext } from 'react'
import { MessageSquareMore } from 'lucide-react-native'
import type { NativeChatAskRowSubject } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-row'
import { nativeChatAskRowCopy } from './native-chat-ask-row-copy'
import {
  matchesMobileNativeChatPromptCard,
  MobileNativeChatPromptCardStateContext,
  type MobileNativeChatPromptRowTarget
} from './mobile-native-chat-prompt-card-state'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { Text as Span, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { paperText, zoomedText } from './mobile-native-chat-message-styles'
import { MobileNativeChatQuestionText } from '../message-content/MobileNativeChatQuestionText'
import { MobileNativeChatEventName, MobileNativeChatEventRow } from './MobileNativeChatEventRow'

/** The chat's ask mark, shared by its asked and answered lines. */
export function MobileNativeChatAskMark(): React.JSX.Element {
  const colors = useUiColors()
  return <Icon icon={MessageSquareMore} size={16} color={colors.mutedForeground} />
}

type AwaitingInputRowProps = {
  /** Null when the payload named none, or the open answer card already shows it. */
  subject: NativeChatAskRowSubject | null
  pending: boolean
  fontScale: number
  // Suppress duplicate question lists when the grouped prompt already renders them.
  listsQuestions?: boolean
  /** False when the open answer card shows the question; the line still opens to it. */
  headline?: boolean
  disclosureKey?: string
  /** Which prompt card owns this pending row; unmatched rows stay disclosed in the transcript. */
  promptTarget?: MobileNativeChatPromptRowTarget
}

/** An ask as one status line, as the desktop's: "Asked:" or "Awaiting user input:" and the question,
 *  which opens in full below it. Only a pending line follows the answer card, so answered history
 *  never re-renders when the card folds. */
export function MobileNativeChatAwaitingInputRow(
  props: AwaitingInputRowProps
): React.JSX.Element | null {
  return props.pending ? <PendingAskRow {...props} /> : <AskRow {...props} />
}

// The card says it all while it shows; folded, the line is what tells you it still waits.
function PendingAskRow(props: AwaitingInputRowProps): React.JSX.Element | null {
  const cardState = useContext(MobileNativeChatPromptCardStateContext)
  const matchedPhase = matchesMobileNativeChatPromptCard(cardState, props.promptTarget)
  const t = useMobileTranslation()
  if (matchedPhase === 'shown') {
    return null
  }
  if (matchedPhase === 'folded') {
    const waiting = nativeChatAskRowCopy(t).waitingForYou
    return (
      <View accessibilityLiveRegion="polite">
        <MobileNativeChatEventRow
          icon={<MobileNativeChatAskMark />}
          label={waiting}
          fontScale={props.fontScale}
        >
          <Span className="text-warning-text">{waiting}</Span>
        </MobileNativeChatEventRow>
      </View>
    )
  }
  return <AskRow {...props} />
}

function AskRow({
  subject,
  pending,
  fontScale,
  listsQuestions = true,
  headline: showsHeadline = true,
  disclosureKey
}: AwaitingInputRowProps): React.JSX.Element {
  const t = useMobileTranslation()
  const copy = nativeChatAskRowCopy(
    t,
    subject?.kind === 'questions' ? subject.questions.length : undefined
  )
  const label = !pending
    ? copy.asked
    : subject === null || !showsHeadline
      ? copy.awaitingUnnamed
      : copy.awaiting
  const headline =
    subject === null || !showsHeadline
      ? null
      : subject.kind === 'question'
        ? subject.text
        : copy.questionCount
  const questions =
    subject === null
      ? null
      : subject.kind === 'question'
        ? [subject.text]
        : listsQuestions
          ? subject.questions
          : null
  return (
    <View accessibilityLiveRegion={pending ? 'polite' : undefined}>
      <MobileNativeChatEventRow
        icon={<MobileNativeChatAskMark />}
        label={[label, headline].filter(Boolean).join(' ')}
        disclosureKey={disclosureKey}
        fontScale={fontScale}
        details={questions ? <AskQuestions questions={questions} fontScale={fontScale} /> : null}
      >
        {label}
        {headline === null ? null : (
          <>
            {' '}
            <MobileNativeChatEventName>{headline}</MobileNativeChatEventName>
          </>
        )}
      </MobileNativeChatEventRow>
    </View>
  )
}

/** Questions in full, numbered when there are several; agent text, so drawn as chat markdown. */
export function AskQuestions({
  questions,
  fontScale
}: {
  questions: readonly string[]
  fontScale: number
}): React.JSX.Element {
  return (
    <>
      {keyedQuestions(questions).map(({ key, entry }, index) => (
        <View key={key} className="flex-row gap-1">
          {/* Numbers stay outside the agent's text so its own markdown cannot restyle them. */}
          {questions.length > 1 ? (
            <Text variant="caption" tone="muted" style={zoomedText('caption', fontScale)}>
              {`${index + 1}.`}
            </Text>
          ) : null}
          <MobileNativeChatQuestionText
            content={entry}
            fontSize={paperText('caption', fontScale).fontSize}
            rangeSelectable
            style={ENTRY_TEXT}
          />
        </View>
      ))}
    </>
  )
}

// Agents may repeat a question, so its text alone is not a unique key.
function keyedQuestions(questions: readonly string[]): { key: string; entry: string }[] {
  const seen = new Map<string, number>()
  return questions.map((entry) => {
    const occurrence = seen.get(entry) ?? 0
    seen.set(entry, occurrence + 1)
    return { key: `${occurrence}:${entry}`, entry }
  })
}

const ENTRY_TEXT = { flex: 1 } as const
