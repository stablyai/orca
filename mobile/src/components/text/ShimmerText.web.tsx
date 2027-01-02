import { Text, type StyleProp, type TextStyle } from 'react-native'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useWorkingShimmer } from '../motion/use-working-motion'

export function ShimmerText({
  children,
  style,
  active = true,
  numberOfLines = 1,
  maxFontSizeMultiplier
}: {
  children: string
  style: StyleProp<TextStyle>
  active?: boolean
  /** 0 lets the words wrap. */
  numberOfLines?: number
  /** What the words lie on, where it isn't a sheet; the page needs none. */
  surfaceColor?: string
  maxFontSizeMultiplier?: number
}) {
  const colors = useMobileColors()
  const shimmer = useWorkingShimmer(active, colors.textMuted, colors.textPrimary)
  return (
    <Text
      ref={shimmer.ref}
      style={[style, { color: colors.textMuted }, shimmer.style]}
      numberOfLines={numberOfLines}
      maxFontSizeMultiplier={maxFontSizeMultiplier}
    >
      {children}
    </Text>
  )
}
