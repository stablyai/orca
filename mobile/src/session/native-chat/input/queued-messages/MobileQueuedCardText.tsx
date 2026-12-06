import { useState } from 'react'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { Text } from '../../../../ui/components/Text'
import { Pressable, View } from '../../../../ui/primitives'

// A clipped message opens in place on tap, inside the queue's own capped scroller.
export function MobileQueuedCardText({
  text,
  lines,
  expanded,
  onToggle
}: {
  text: string
  /** Lines shown before the ellipsis. */
  lines: number
  expanded: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const [clipped, setClipped] = useState(false)
  const measure = (
    <Text
      variant="subhead"
      className="absolute right-0 left-0 opacity-0"
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onTextLayout={(event) => setClipped(event.nativeEvent.lines.length > lines)}
    >
      {text}
    </Text>
  )
  const shown = (
    <Text variant="subhead" numberOfLines={expanded ? undefined : lines}>
      {text}
    </Text>
  )
  return (
    // Clip the full-text probe so it cannot stretch the queue's scroll range.
    <View className="overflow-hidden">
      {measure}
      {clipped || expanded ? (
        <Pressable
          className="active:opacity-85"
          testID="queued-card-text"
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityHint={
            expanded
              ? t('session.queuedCardText.showLessHint', 'Shows less of the message')
              : t('session.queuedCardText.showMoreHint', 'Shows the whole message')
          }
          onPress={onToggle}
        >
          {shown}
        </Pressable>
      ) : (
        shown
      )}
    </View>
  )
}
