// One question with one answer to pick, the same wherever it is asked (its chat, the Items list, its
// page): a button per answer, the recommended one filled in the card's main place, and one tap answers.
import { View, type StyleProp, type ViewStyle } from 'react-native'
import { nativeChatQuestionOptionLabel } from '#shared/native-chat/input/questions/native-chat-question-option-label'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { triggerSelection } from '../../../../platform/haptics/haptics'
import { MobileNativeChatCardActions } from './MobileNativeChatCard'
import {
  MobileNativeChatCardButton,
  type MobileNativeChatCardAction
} from './MobileNativeChatCardButton'

export type MobileNativeChatAnswer = {
  label: string
  /** What picking it means, in the asker's words. */
  detail?: string
  recommended?: boolean
  onPress: () => void
}

/** `spoken` names the question in each button's spoken label, for a list that holds several. */
export function mobileNativeChatAnswerActions(
  answers: readonly MobileNativeChatAnswer[],
  t: Translate,
  { spoken, disabled }: { spoken?: (label: string) => string; disabled?: boolean } = {}
): { actions: MobileNativeChatCardAction[]; quiet: boolean } {
  const read = answers.map((answer) => {
    const { shown, recommended } = nativeChatQuestionOptionLabel(answer.label)
    return { ...answer, shown, recommended: answer.recommended === true || recommended }
  })
  return {
    quiet: !read.some(({ recommended }) => recommended),
    actions: [
      ...read.filter(({ recommended }) => recommended),
      ...read.filter(({ recommended }) => !recommended)
    ].map(({ shown, detail, recommended, onPress }) => ({
      label: shown,
      detail,
      disabled,
      accessibilityLabel: [
        spoken?.(shown) ?? shown,
        recommended ? t('chat.ask.recommended', 'Recommended') : null,
        detail
      ]
        .filter(Boolean)
        .join(', '),
      onPress: () => {
        triggerSelection()
        onPress()
      }
    }))
  }
}

export function MobileNativeChatAnswerButtons({
  answers,
  other,
  spoken,
  disabled,
  style
}: {
  answers: readonly MobileNativeChatAnswer[]
  /** Your own words, where the question takes them. */
  other?: { label: string; onPress: () => void }
  spoken?: (label: string) => string
  disabled: boolean
  style?: StyleProp<ViewStyle>
}): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <View style={style}>
      <MobileNativeChatCardActions
        {...mobileNativeChatAnswerActions(answers, t, { spoken, disabled })}
        fontScale={1}
        style={UNDER_ITS_QUESTION}
      />
      {other ? (
        <MobileNativeChatCardButton
          action={{ ...other, disabled, accessibilityLabel: spoken?.(other.label) }}
          kind={answers.length > 0 ? 'bare' : 'soft'}
          shares={false}
        />
      ) : null}
    </View>
  )
}

const UNDER_ITS_QUESTION: ViewStyle = { marginTop: 0 }
