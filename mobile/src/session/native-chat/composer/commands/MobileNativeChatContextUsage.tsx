import { memo } from 'react'
import Svg, { Circle } from 'react-native-svg'
import {
  contextUsageRingReadout,
  type NativeChatContextUsageSummary
} from '../../../../../../src/shared/native-chat/native-chat-context-usage-summary'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { Button } from '../../../../ui/components/Button'
import { ListRow } from '../../../../ui/components/ListRow'
import { ListSection } from '../../../../ui/components/ListSection'
import { Text, type TextTone } from '../../../../ui/components/Text'
import { cn, View } from '../../../../ui/primitives'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import type { UiColorName } from '../../../../ui/theme/tokens'

/** Below this share used, context is not worth a line in the composer. */
const NEAR_LIMIT_PERCENTAGE = 80
const RING_SIZE = 16
const RING_STROKE = 2
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

export type MobileNativeChatContext = {
  usage: NativeChatContextUsageSummary | null
  /** Sends the agent's /compact; absent where the agent has none. */
  onCompact?: () => void
}

/** The context line is showing, which keeps the composer whole so its warning and Compact stay in view. */
export function mobileNativeChatContextNearLimit(
  usage: NativeChatContextUsageSummary | null
): boolean {
  return usage !== null && usage.percentage >= NEAR_LIMIT_PERCENTAGE
}

type ContextTint = { tone: TextTone; color: UiColorName; fill: string }

function contextTint(percentage: number): ContextTint {
  return percentage >= NEAR_LIMIT_PERCENTAGE + 10
    ? { tone: 'danger', color: 'dangerText', fill: 'bg-danger' }
    : percentage >= NEAR_LIMIT_PERCENTAGE
      ? { tone: 'warning', color: 'warningText', fill: 'bg-warning' }
      : { tone: 'muted', color: 'mutedForeground', fill: 'bg-muted-foreground' }
}

/** The composer's one context line, shown only near the window's end; the options sheet has the rest. */
export const MobileNativeChatContextLimitLine = memo(function MobileNativeChatContextLimitLine({
  usage,
  onCompact
}: MobileNativeChatContext): React.JSX.Element | null {
  const colors = useUiColors()
  const t = useMobileTranslation()
  if (!usage || !mobileNativeChatContextNearLimit(usage)) {
    return null
  }
  const { filled } = contextUsageRingReadout(usage)
  const tint$ = contextTint(usage.percentage)
  const tint = colors[tint$.color]
  const left = String(Math.max(0, 100 - Math.round(filled)))
  return (
    <View
      className="mb-2 min-h-[22px] flex-row items-center gap-2 px-1.5"
      testID="native-chat-context-usage"
    >
      <Svg
        width={RING_SIZE}
        height={RING_SIZE}
        viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
        style={{ transform: [{ rotate: '-90deg' }] }}
        pointerEvents="none"
      >
        <Circle
          cx={RING_SIZE / 2}
          cy={RING_SIZE / 2}
          r={RING_RADIUS}
          fill="none"
          stroke={tint}
          strokeWidth={RING_STROKE}
          opacity={0.25}
        />
        <Circle
          cx={RING_SIZE / 2}
          cy={RING_SIZE / 2}
          r={RING_RADIUS}
          fill="none"
          stroke={tint}
          strokeWidth={RING_STROKE}
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={RING_CIRCUMFERENCE * (1 - filled / 100)}
        />
      </Svg>
      <Text
        variant="subhead"
        weight="medium"
        tone={tint$.tone}
        numberOfLines={1}
        className="min-w-0 flex-1"
      >
        {t('chat.contextUsage.left', '{{percent}}% context left', { percent: left })}
      </Text>
      {onCompact ? (
        <Button
          label={t('chat.contextUsage.compact', 'Compact')}
          variant="tertiary"
          size="sm"
          onPress={onCompact}
        />
      ) : null}
    </View>
  )
})

/** The options sheet's Context section: the share used with its bar, then Compact. */
export function MobileNativeChatContextSection({
  usage,
  onCompact
}: MobileNativeChatContext): React.JSX.Element | null {
  const t = useMobileTranslation()
  if (!usage) {
    return null
  }
  const { filled } = contextUsageRingReadout(usage)
  return (
    <ListSection header={t('chat.contextUsage.title', 'Context')}>
      <View key="usage" className="gap-2 px-4 py-3">
        <Text>
          {t('chat.contextUsage.used', '{{percent}}% used', {
            percent: String(Math.round(filled))
          })}
        </Text>
        <View className="h-1 overflow-hidden rounded-full bg-fill">
          <View
            className={cn('h-full rounded-full', contextTint(usage.percentage).fill)}
            style={{ width: `${filled}%` }}
          />
        </View>
      </View>
      {onCompact ? (
        <ListRow
          key="compact"
          title={t('chat.contextUsage.compact', 'Compact')}
          tone="action"
          onPress={onCompact}
        />
      ) : null}
    </ListSection>
  )
}
