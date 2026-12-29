import type { ReactNode } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'

export type AnimatedBotAvatarProps = {
  uri: string
  pixels: number
  style: StyleProp<ViewStyle>
  children: ReactNode
}

// The page already draws the original PNG with the browser's image decoder.
export function AnimatedBotAvatar({ children }: AnimatedBotAvatarProps) {
  return children
}
