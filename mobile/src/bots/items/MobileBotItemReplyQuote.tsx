// A reply's quote of the question it answers: one muted line above its text; a tap shows the question.
import { CornerDownRight } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { sliceAtCodeUnitLimit } from '../../../../src/shared/text/surrogate-safe-text-slice'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressScaleStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'

export function MobileBotItemReplyQuote({
  text,
  onShowQuestion
}: {
  text: string
  /** Null while the question isn't in the Activity read so far. */
  onShowQuestion: (() => void) | null
}) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const t = useMobileTranslation()
  const line = (
    <>
      <Icon icon={CornerDownRight} size={16} color={colors.mutedForeground} />
      <Text variant="caption" tone="muted" className="shrink" numberOfLines={1}>
        {t('bots.items.comment.replyingTo', 'Replying to:')}{' '}
        <Text variant="caption" tone="muted" weight="medium">
          {text}
        </Text>
      </Text>
    </>
  )
  if (!onShowQuestion) {
    return <View className="mb-1 max-w-full flex-row items-center gap-1 self-start">{line}</View>
  }
  return (
    <Pressable
      className="mb-1 max-w-full self-start"
      onPress={onShowQuestion}
      accessibilityRole="button"
      accessibilityLabel={t(
        'bots.items.activity.replyingTo',
        'Replying to: {{question}}. Go to the question',
        { question: sliceAtCodeUnitLimit(text, 80) }
      )}
      hitSlop={6}
    >
      {({ pressed }) => (
        <MotionSurface
          className="flex-row items-center gap-1"
          style={pressScaleStyle(pressed, reduceMotion)}
        >
          {line}
        </MotionSurface>
      )}
    </Pressable>
  )
}
