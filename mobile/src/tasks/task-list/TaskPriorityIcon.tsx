import Svg, { Circle, Rect } from 'react-native-svg'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { TaskPriority } from './task-priority'

const BARS = [
  { x: 1, height: 5 },
  { x: 5.5, height: 8 },
  { x: 10, height: 11 }
] as const

/** Linear's priority marks, in grey only: bars for High to Low, a filled square with "!" for Urgent. */
export function TaskPriorityIcon({ priority }: { priority: TaskPriority }) {
  const colors = useMobileColors()
  // The line's own grey: solid shapes already read heavier than its text.
  const fill = colors.textMuted
  return (
    <Svg width={14} height={14} viewBox="0 0 14 14">
      {priority === 1 ? (
        <>
          <Rect width={14} height={14} rx={3} fill={fill} />
          <Rect x={6.2} y={3} width={1.6} height={5} rx={0.8} fill={colors.groupedPage} />
          <Circle cx={7} cy={10.4} r={1} fill={colors.groupedPage} />
        </>
      ) : (
        BARS.map(({ x, height }, index) => (
          <Rect
            key={x}
            x={x}
            y={13 - height}
            width={3}
            height={height}
            rx={1}
            fill={fill}
            fillOpacity={index < 5 - priority ? 1 : 0.3}
          />
        ))
      )}
    </Svg>
  )
}
