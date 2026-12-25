import Svg, { Circle, Path } from 'react-native-svg'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

type ItemsIconProps = { size?: number; color?: string }

/** Items: two bars on NavBarButton's icon grid (a 22 pt box with a 2 pt line). */
export function ItemsIcon({ size = 22, color }: ItemsIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 22 22" fill="none">
      <Path d="M3 8H19M3 17H13.96" stroke={color} strokeWidth={2} strokeLinecap="round" />
    </Svg>
  )
}

/** Items with something that needs the user: a dot takes the top bar's end. */
export function ItemsNeedYouIcon({ size = 22, color }: ItemsIconProps) {
  const colors = useMobileColors()
  return (
    <Svg width={size} height={size} viewBox="0 0 22 22" fill="none">
      <Path d="M3 8H9.5M3 17H13.96" stroke={color} strokeWidth={2} strokeLinecap="round" />
      <Circle cx={16} cy={8} r={4} fill={colors.agentQuestion} />
    </Svg>
  )
}
