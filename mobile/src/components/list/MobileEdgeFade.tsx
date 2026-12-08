import { useId } from 'react'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'

const EDGE_CLASS = {
  top: 'absolute inset-x-0 top-0',
  bottom: 'absolute inset-x-0 bottom-0',
  left: 'absolute inset-y-0 left-0',
  right: 'absolute inset-y-0 right-0'
} as const

export function MobileEdgeFade({
  edge,
  size = 16,
  color
}: {
  edge: 'top' | 'bottom' | 'left' | 'right'
  size?: number
  /** The surface it fades into; the card's by default. */
  color?: string
}): React.JSX.Element {
  const colors = useUiColors()
  const id = `edge-fade-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const horizontal = edge === 'left' || edge === 'right'
  const start = edge === 'top' || edge === 'left'
  const surface = color ?? colors.card
  return (
    <View
      pointerEvents="none"
      className={EDGE_CLASS[edge]}
      style={horizontal ? { width: size } : { height: size }}
    >
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient
            id={id}
            x1="0"
            y1="0"
            x2={horizontal ? '1' : '0'}
            y2={horizontal ? '0' : '1'}
          >
            <Stop offset="0" stopColor={surface} stopOpacity={start ? 1 : 0} />
            <Stop offset="1" stopColor={surface} stopOpacity={start ? 0 : 1} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  )
}
