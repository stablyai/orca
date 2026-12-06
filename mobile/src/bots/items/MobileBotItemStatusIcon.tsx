// An item's status glyph, as the desktop draws it: Planned a dashed ring, In progress a spinner while a linked
// worker runs (a ring otherwise), Waiting a grey ring with its lower half filled, Needs you a warning dot
// (faint once stale), Done a check, Canceled a slashed circle.
import Svg, { Circle, Path } from 'react-native-svg'
import { CircleCheck, CircleSlash } from 'lucide-react-native'
import type { BotItemStatus } from '../../../../src/shared/bots/bot-items'
import { LoadingSpinner } from '../../components/feedback/LoadingSpinner'
import { cn, View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'

export function MobileBotItemStatusIcon({
  status,
  live = false,
  stale = false,
  size = 10
}: {
  status: BotItemStatus
  live?: boolean
  stale?: boolean
  size?: number
}): React.JSX.Element {
  const colors = useUiColors()
  const box = { width: size, height: size }
  switch (status) {
    case 'needs_you':
      return (
        <View
          className={cn('shrink-0 rounded-full', stale ? 'bg-faint-foreground' : 'bg-warning')}
          style={box}
        />
      )
    case 'working':
      return live ? (
        <LoadingSpinner size={size} color={colors.warningText} />
      ) : (
        <View className="shrink-0 rounded-full border-2 border-warning" style={box} />
      )
    case 'waiting':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Circle
            cx={12}
            cy={12}
            r={10}
            stroke={colors.mutedForeground}
            strokeWidth={(2 * 24) / size}
          />
          <Path d="M4.4 12a7.6 7.6 0 0 0 15.2 0z" fill={colors.mutedForeground} />
        </Svg>
      )
    case 'planned':
      return (
        <View
          className="shrink-0 rounded-full border-[1.5px] border-dashed border-muted-foreground"
          style={box}
        />
      )
    case 'done':
      return <CircleCheck size={size} strokeWidth={2} color={colors.successText} />
    case 'canceled':
      return <CircleSlash size={size} strokeWidth={2} color={colors.mutedForeground} />
  }
}
