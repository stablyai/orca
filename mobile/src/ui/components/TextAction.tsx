import { Platform, Pressable } from 'react-native'
import { MotionView } from '../../components/motion/css-transition'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { pressScaleDimStyle } from '../motion/press-motion'
import { hitTarget, space } from '../theme/tokens'
import { textVariants } from '../theme/typography'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'
import { Text, type TextTone, type TextWeight } from './Text'

// The 20 pt line grows to a 44 target, and short labels get width, without moving the text; padding, because the page ignores hitSlop.
const TARGET_INSET = (hitTarget - textVariants.subhead.lineHeight) / 2

// Android's 48 dp target around the 44.
const ANDROID_HIT_SLOP = Platform.OS === 'android' ? 2 : undefined

const sheet = uiStyleSheet(() => ({
  target: {
    paddingVertical: TARGET_INSET,
    marginVertical: -TARGET_INSET,
    paddingHorizontal: space[2],
    marginHorizontal: -space[2]
  }
}))

// A bare subhead text action, as EmptyState's link and Banner's action draw it (Button has no unpadded look).
export function TextAction({
  label,
  onPress,
  tone,
  weight
}: {
  label: string
  onPress: () => void
  tone: TextTone
  weight: TextWeight
}): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const reduceMotion = useReduceMotion()
  return (
    <Pressable onPress={onPress} hitSlop={ANDROID_HIT_SLOP} role="button" style={styles.target}>
      {({ pressed }) => (
        <MotionView style={pressScaleDimStyle(pressed, reduceMotion)}>
          <Text variant="subhead" tone={tone} weight={weight}>
            {label}
          </Text>
        </MotionView>
      )}
    </Pressable>
  )
}
