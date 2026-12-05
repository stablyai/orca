// A card's bar, line or pie chart on the phone, from the same geometry the desktop draws.

import { Text, View } from 'react-native'
import Svg, { Circle, Line, Path, Rect, Text as SvgText } from 'react-native-svg'
import { orcaUiChartView } from '../../../../../src/shared/native-chat/cards/orca-ui-chart-geometry'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { cardStyles } from './mobile-native-chat-card-styles'
import type { MobileNativeChatCardNodeProps } from './mobile-native-chat-cards-context'

/** Orca's chart colors (--chart-1..5), the same in light and dark. */
const COLORS = ['#8ec5ff', '#2b7fff', '#155dfc', '#1447e6', '#193cb8'] as const
const color = (series: number): string => COLORS[series % 5]

export function MobileNativeChatCardChart({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const colors = useMobileColors()
  const { geometry, title, pie, value, legend, rows } = orcaUiChartView(component, scope)
  // Screen readers hear the numbers, not the shapes.
  const spoken = rows.map((row) => `${row.label}: ${row.values.join(', ')}`).join('; ')
  return (
    <View
      style={{ gap: 6 }}
      accessible
      accessibilityRole="image"
      accessibilityLabel={`${title ? `${title}. ` : ''}${spoken}`}
    >
      {title ? <Text style={styles.label}>{title}</Text> : null}
      <Svg
        width="100%"
        height={undefined}
        viewBox={`0 0 ${geometry.width} ${geometry.height}`}
        style={{ aspectRatio: geometry.width / geometry.height }}
      >
        {geometry.ticks.map((tick) => [
          <Line
            key={`l${tick.value}`}
            x1={geometry.plot.left}
            x2={geometry.plot.right}
            y1={tick.y}
            y2={tick.y}
            stroke={colors.separator}
            strokeWidth={0.5}
          />,
          <SvgText
            key={`t${tick.value}`}
            x={geometry.plot.left - 4}
            y={tick.y + 3}
            textAnchor="end"
            fontSize={9}
            fill={colors.textSecondary}
          >
            {value(tick.value)}
          </SvgText>
        ])}
        {geometry.marks.map((mark) => {
          switch (mark.kind) {
            case 'rect':
              return (
                <Rect
                  key={`rect:${mark.series}:${mark.index}`}
                  x={mark.x}
                  y={mark.y}
                  width={mark.width}
                  height={mark.height}
                  rx={1.5}
                  fill={color(mark.series)}
                />
              )
            case 'line':
              return (
                <Path
                  key={`line:${mark.series}`}
                  d={mark.d}
                  fill="none"
                  stroke={color(mark.series)}
                  strokeWidth={2}
                  strokeLinejoin="round"
                />
              )
            case 'dot':
              return (
                <Circle
                  key={`dot:${mark.series}:${mark.index}`}
                  cx={mark.cx}
                  cy={mark.cy}
                  r={2.5}
                  fill={color(mark.series)}
                />
              )
            case 'slice':
              return (
                <Path
                  key={`slice:${mark.index}`}
                  d={mark.d}
                  fill={color(mark.series)}
                  stroke={colors.chatPanel}
                  strokeWidth={1}
                />
              )
          }
        })}
        {geometry.categories.map((category) => (
          <SvgText
            key={category.x}
            x={category.x}
            y={geometry.height - 8}
            textAnchor="middle"
            fontSize={9}
            fill={colors.textSecondary}
          >
            {category.label.length > 12 ? `${category.label.slice(0, 11)}…` : category.label}
          </SvgText>
        ))}
      </Svg>
      {legend.length > 1 || pie ? (
        <View style={styles.row}>
          {legend.map((entry, index) => (
            // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Legend entries follow the chart's series or labels in order; labels can repeat.
            <View key={index} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <View
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 2,
                  backgroundColor: color(entry.series)
                }}
              />
              <Text style={styles.caption}>{entry.label}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  )
}
