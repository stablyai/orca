import type { ReactNode } from 'react'
import { Pressable, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { zoomedText } from '../messages/mobile-native-chat-message-styles'

export const BOT_CARD_AVATAR_SIZE = 24

/** Every phone bot card: a card with a hairline edge, a 24 pt avatar tile, a caption heading over a
 *  subhead title, and its body. `onToggle` makes the head fold the card open. */
export function MobileBotCardFrame({
  avatar,
  heading,
  trailing,
  title,
  titleLines = 1,
  meta,
  fontScale,
  onToggle,
  expanded,
  testID,
  children
}: {
  avatar: ReactNode
  heading?: string
  trailing?: ReactNode
  title?: string
  titleLines?: number
  meta?: ReactNode
  fontScale: number
  onToggle?: () => void
  expanded?: boolean
  testID?: string
  children?: ReactNode
}): React.JSX.Element {
  const head = (
    <View className="min-h-11 flex-row items-start gap-2 px-3 py-2">
      <View className="mt-0.5 size-6 items-center justify-center overflow-hidden rounded-sm bg-fill">
        {avatar}
      </View>
      <View className="min-w-0 flex-1">
        {heading || trailing ? (
          <View className="flex-row items-center gap-1">
            {heading ? (
              <Text
                variant="caption"
                tone="muted"
                className="shrink"
                style={zoomedText('caption', fontScale)}
                numberOfLines={1}
              >
                {heading}
              </Text>
            ) : null}
            {trailing}
          </View>
        ) : null}
        {title ? (
          <Text
            variant="subhead"
            weight="semibold"
            style={zoomedText('subhead', fontScale)}
            numberOfLines={titleLines}
          >
            {title}
          </Text>
        ) : null}
        {meta}
      </View>
    </View>
  )
  return (
    <View className="rounded-lg border border-separator bg-card" testID={testID}>
      {onToggle ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: expanded === true }}
          onPress={onToggle}
          className="rounded-lg"
        >
          {head}
        </Pressable>
      ) : (
        head
      )}
      {children ? <View className="gap-2 px-3 pb-2">{children}</View> : null}
    </View>
  )
}

/** A card's meta line under its title, caption. */
export function MobileBotCardMeta({
  children,
  fontScale,
  lines = 1
}: {
  children: ReactNode
  fontScale: number
  lines?: number
}): React.JSX.Element {
  return (
    <Text
      variant="caption"
      tone="muted"
      style={zoomedText('caption', fontScale)}
      numberOfLines={lines}
    >
      {children}
    </Text>
  )
}

/** The card's left-aligned row of pills. */
export function MobileBotCardActions({ children }: { children: ReactNode }): React.JSX.Element {
  return <View className="flex-row flex-wrap items-center gap-2">{children}</View>
}
