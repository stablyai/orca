import type { TextStyle } from 'react-native'
import { View } from '../../../../ui/primitives'
import { Avatar, type AvatarSize } from '../../../../ui/components/Avatar'

// Paper's avatar sizes; a requested size takes the nearest one at or above it.
function avatarSize(size: number): AvatarSize {
  return size <= 24 ? 24 : size <= 32 ? 32 : size <= 40 ? 40 : 56
}

// A comment author's face: Paper's circle Avatar with initials from the login, or from `label`.
export function PrCommentAvatar({
  login,
  label,
  size = 32
}: {
  login: string
  /** The letters drawn, when not the login's first two: a name's initials. */
  label?: string
  size?: number
  /** Unused: Paper's Avatar sets the initials' style by its size. */
  labelType?: TextStyle
}) {
  const name = login.replace(/\[bot\]$/i, '')
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Avatar size={avatarSize(size)} name={label ?? name.slice(0, 2)} />
    </View>
  )
}
