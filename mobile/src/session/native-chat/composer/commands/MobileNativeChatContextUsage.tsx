import { memo } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import Svg, { Circle } from 'react-native-svg'
import {
  contextUsageRingReadout,
  type NativeChatContextUsageSummary
} from '../../../../../../src/shared/native-chat/native-chat-context-usage-summary'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  pressedStyle,
  radii,
  spacing,
  typography,
  type MobilePalette
} from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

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

function contextTint(percentage: number, colors: MobilePalette): string {
  return percentage >= NEAR_LIMIT_PERCENTAGE + 10
    ? colors.statusRed
    : percentage >= NEAR_LIMIT_PERCENTAGE
      ? colors.statusAmber
      : colors.textSecondary
}

/** A ring that fills with the share of the window used. */
function ContextRing({ filled, tint }: { filled: number; tint: string }): React.JSX.Element {
  return (
    <Svg
      width={RING_SIZE}
      height={RING_SIZE}
      viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
      style={ringStyles.ring}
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
  )
}

function contextTokenCounts(
  t: Translate,
  tokens: ReturnType<typeof contextUsageRingReadout>['tokens'],
  estimated: boolean
): string | undefined {
  if (!tokens) {
    return undefined
  }
  const counts = t('chat.contextUsage.tokens', '{{used}} of {{window}} tokens', tokens)
  return estimated
    ? t('chat.contextUsage.estimatedTokens', '{{counts}} (estimated)', { counts })
    : counts
}

/** The options sheet's header button: the ring, which opens the Context page. */
export function MobileNativeChatContextRingButton({
  usage,
  onPress
}: {
  usage: NativeChatContextUsageSummary
  onPress: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { filled, tokens } = contextUsageRingReadout(usage)
  const title = t('chat.contextUsage.title', 'Context')
  const used = t('chat.contextUsage.used', '{{percent}}% used', {
    percent: String(Math.round(filled))
  })
  const tokenCounts = contextTokenCounts(t, tokens, usage.estimated)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={tokenCounts ? `${title}, ${used}, ${tokenCounts}` : `${title}, ${used}`}
      onPress={onPress}
      style={({ pressed }) => [styles.ringButton, pressed && pressedStyle]}
    >
      <ContextRing filled={filled} tint={contextTint(usage.percentage, colors)} />
    </Pressable>
  )
}

/** The composer's one context line, shown only near the window's end; the options sheet has the rest. */
export const MobileNativeChatContextLimitLine = memo(function MobileNativeChatContextLimitLine({
  usage,
  onCompact
}: MobileNativeChatContext): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  if (!usage || !mobileNativeChatContextNearLimit(usage)) {
    return null
  }
  const { filled } = contextUsageRingReadout(usage)
  const tint = contextTint(usage.percentage, colors)
  const left = String(Math.max(0, 100 - Math.round(filled)))
  return (
    <View style={styles.line} testID="native-chat-context-usage">
      <ContextRing filled={filled} tint={tint} />
      <Text style={[styles.lineText, { color: tint }]} numberOfLines={1}>
        {t('chat.contextUsage.left', '{{percent}}% context left', { percent: left })}
      </Text>
      {onCompact ? (
        <Pressable
          accessibilityRole="button"
          hitSlop={HIT_SLOP}
          onPress={onCompact}
          style={({ pressed }) => pressed && pressedStyle}
        >
          <Text style={styles.compact}>{t('chat.contextUsage.compact', 'Compact')}</Text>
        </Pressable>
      ) : null}
    </View>
  )
})

// The line is 22 pt tall; the slop grows Compact to a 44 pt target.
const HIT_SLOP = { top: 11, bottom: 11, left: spacing.sm, right: spacing.sm }

/** The options sheet's Context page: share used, token counts, bar, and trailing Compact. */
export function MobileNativeChatContextSection({
  usage,
  onCompact,
  onClose
}: MobileNativeChatContext & { onClose: () => void }): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  if (!usage) {
    return null
  }
  const { filled, tokens } = contextUsageRingReadout(usage)
  return (
    <ListGroup>
      <ListRow
        title={t('chat.contextUsage.used', '{{percent}}% used', {
          percent: String(Math.round(filled))
        })}
        subtitle={contextTokenCounts(t, tokens, usage.estimated)}
        detail={
          <View style={styles.track}>
            <View
              style={[
                styles.fill,
                { width: `${filled}%`, backgroundColor: contextTint(usage.percentage, colors) }
              ]}
            />
          </View>
        }
        accessory={
          onCompact ? (
            <Pressable
              accessibilityRole="button"
              hitSlop={HIT_SLOP}
              onPress={() => {
                onClose()
                onCompact()
              }}
              style={({ pressed }) => pressed && pressedStyle}
            >
              <Text style={styles.compact}>{t('chat.contextUsage.compact', 'Compact')}</Text>
            </Pressable>
          ) : undefined
        }
      />
    </ListGroup>
  )
}

const ringStyles = StyleSheet.create({
  ring: { transform: [{ rotate: '-90deg' }] }
})

const stylesSheet = themedStyleSheet((colors) => ({
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 22,
    paddingHorizontal: 6,
    marginBottom: spacing.sm
  },
  lineText: {
    flex: 1,
    minWidth: 0,
    fontSize: typography.bodySize,
    fontWeight: '500'
  },
  compact: {
    color: colors.accentBlue,
    fontSize: typography.bodySize,
    fontWeight: '500'
  },
  // A 44 pt target around the 16 pt ring.
  ringButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  track: {
    height: 4,
    marginTop: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill,
    overflow: 'hidden'
  },
  fill: {
    height: '100%',
    borderRadius: radii.pill
  }
}))
