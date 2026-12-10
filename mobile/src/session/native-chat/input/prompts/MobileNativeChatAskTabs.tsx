import { Pressable, ScrollView, Text } from 'react-native'
import { Check } from 'lucide-react-native'
import type { AskPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { mobileNativeChatAskStylesSheet as stylesSheet } from './MobileNativeChatAsk.styles'

/** One tab per question when the card holds several, a check on each answered one. */
export function MobileNativeChatAskTabs({
  questions,
  index,
  answered,
  disabled,
  onPick
}: {
  questions: AskPrompt['questions']
  index: number
  answered: (question: number) => boolean
  disabled: boolean
  onPick: (question: number) => void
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
          onPress={() => onPick(i)}
        >
          <Text style={[styles.tabText, i === index && styles.tabTextActive]} numberOfLines={1}>
            {qq.header || t('chat.ask.step', 'Step {{step}}', { step: i + 1 })}
          </Text>
          {answered(i) ? <Check size={11} color={colors.statusGreen} strokeWidth={3} /> : null}
        </Pressable>
      ))}
    </ScrollView>
  )
}
