// The bot at the top of Share and of a shared link's review: its face, name and purpose, as an
// empty state sets its title and line.
import type { ReactNode } from 'react'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'
import type { MobileBotAvatarSource } from '../host-bot-row-facts'
import { MobileBotAvatar } from '../MobileBotAvatar'

export function MobileBotShareHero(props: {
  avatar: MobileBotAvatarSource
  /** Paper's avatar sizes. */
  faceSize: 24 | 32 | 40 | 56
  name: string
  purpose: string | null
  purposeLines: number
  /** A line under the purpose, e.g. who shared it and when. */
  children?: ReactNode
}) {
  return (
    <View className="items-center gap-1 px-4 py-2">
      <MobileBotAvatar avatar={props.avatar} size={props.faceSize} />
      <Text variant="title" numberOfLines={2} className="mt-2 text-center">
        {props.name}
      </Text>
      {props.purpose ? (
        <Text
          variant="subhead"
          tone="muted"
          numberOfLines={props.purposeLines}
          className="text-center"
        >
          {props.purpose}
        </Text>
      ) : null}
      {props.children}
    </View>
  )
}
