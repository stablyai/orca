import { Check } from 'lucide-react-native'
import type { AskPrompt } from '#shared/native-chat/input/questions/native-chat-ask-types'
import { MobileSegmentedControl } from '../../../../components/controls/MobileSegmentedControl'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { mobileNativeChatAskStylesSheet as stylesSheet } from './MobileNativeChatAsk.styles'

/** A multi-question ask's step tabs: each question's header, ticked once it has an answer. */
export function MobileNativeChatAskStepTabs({
  questions,
  index,
  disabled,
  inScroll,
  isAnswered,
  onShow
}: {
  questions: AskPrompt['questions']
  index: number
  disabled: boolean
  /** Drawn inside the card's scroll view, which brings the side padding. */
  inScroll: boolean
  isAnswered: (qi: number) => boolean
  onShow: (qi: number) => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  return (
    <MobileSegmentedControl
      tabs
      scrollWhenCrowded
      style={[styles.tabs, inScroll && styles.tabsInScroll]}
      disabled={disabled}
      selected={String(index)}
      onSelect={(step) => onShow(Number(step))}
      segments={questions.map((qq, i) => ({
        value: String(i),
        label: qq.header || t('chat.ask.step', 'Step {{step}}', { step: i + 1 }),
        trailing: isAnswered(i) ? (
          <Check size={12} color={colors.statusGreen} strokeWidth={3} />
        ) : undefined
      }))}
    />
  )
}
