import { Text, type StyleProp, type TextStyle } from 'react-native'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useWorkingShimmer } from '../motion/use-working-motion'

export function ShimmerText({
  children,
  style,
  active = true,
  maxFontSizeMultiplier
}: {
  children: string
  style: StyleProp<TextStyle>
  active?: boolean
  maxFontSizeMultiplier?: number
}) {
  const colors = useMobileColors()
  const shimmer = useWorkingShimmer(active, colors.textMuted, colors.textPrimary)
  return (
    <Text
      ref={shimmer.ref}
      style={[style, { color: colors.textMuted }, shimmer.style]}
      numberOfLines={1}
      maxFontSizeMultiplier={maxFontSizeMultiplier}
    >
      {children}
    </Text>
  )
}
