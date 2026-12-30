import { Pressable, ScrollView, Text } from 'react-native'
import { Check } from 'lucide-react-native'
import type { AskPrompt } from '#shared/native-chat/input/questions/native-chat-ask-types'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { mobileNativeChatAskStylesSheet as stylesSheet } from './MobileNativeChatAsk.styles'

/** A multi-question ask's step tabs: each question's header, ticked once it has an answer. */
export function MobileNativeChatAskStepTabs({
  questions,
  index,
  disabled,
  isAnswered,
  onShow
}: {
  questions: AskPrompt['questions']
  index: number
  disabled: boolean
  isAnswered: (qi: number) => boolean
  onShow: (qi: number) => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.tabs}
      contentContainerStyle={styles.tabsContent}
      keyboardShouldPersistTaps="always"
      accessibilityRole="tablist"
    >
      {questions.map((qq, i) => (
        <Pressable
          // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Questions are positional: selections are index-addressed and a prompt never reorders them.
          key={i}
          style={({ pressed }) => [
            styles.tab,
            i === index && styles.tabActive,
            pressed && pressedStyle
          ]}
          disabled={disabled}
          accessibilityRole="tab"
          aria-selected={i === index}
          onPress={() => onShow(i)}
        >
          <Text style={[styles.tabText, i === index && styles.tabTextActive]} numberOfLines={1}>
            {qq.header || t('chat.ask.step', 'Step {{step}}', { step: i + 1 })}
          </Text>
          {isAnswered(i) ? <Check size={11} color={colors.statusGreen} strokeWidth={3} /> : null}
        </Pressable>
      ))}
    </ScrollView>
  )
}
