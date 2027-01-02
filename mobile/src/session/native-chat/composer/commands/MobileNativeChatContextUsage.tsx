import { memo } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import Svg, { Circle } from 'react-native-svg'
import {
  contextUsageRingReadout,
  contextUsageRowGroup,
  formatContextTokenCount,
  keyContextUsageRows,
  type NativeChatContextUsageSummary
} from '#shared/native-chat/native-chat-context-usage-summary'
import { LIST_ROW_PADDING, ListGroup, ListRow } from '../../../../components/list/ListGroup'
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
  const { filled } = contextUsageRingReadout(usage)
  const used = t('chat.contextUsage.used', '{{percent}}% used', {
    percent: String(Math.round(filled))
  })
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${t('chat.contextUsage.title', 'Context')}, ${used}`}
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

/** Keyed by the provider's stable row id; unknown or missing ids show the provider's name. */
const CATEGORY_LABELS = new Map<string, (t: Translate) => string>([
  ['system_prompt', (t) => t('chat.contextUsage.categories.systemPrompt', 'System prompt')],
  ['system_tools', (t) => t('chat.contextUsage.categories.systemTools', 'System tools')],
  ['system_tools_deferred', (t) => t('chat.contextUsage.categories.systemTools', 'System tools')],
  ['mcp_tools', (t) => t('chat.contextUsage.categories.mcpTools', 'MCP tools')],
  ['mcp_tools_deferred', (t) => t('chat.contextUsage.categories.mcpTools', 'MCP tools')],
  [
    'mcp_instructions',
    (t) => t('chat.contextUsage.categories.mcpInstructions', 'MCP instructions')
  ],
  ['custom_agents', (t) => t('chat.contextUsage.categories.customAgents', 'Custom agents')],
  ['memory_files', (t) => t('chat.contextUsage.categories.memoryFiles', 'Memory files')],
  ['skills', (t) => t('chat.contextUsage.categories.skills', 'Skills')],
  ['messages', (t) => t('chat.contextUsage.categories.messages', 'Messages')],
  [
    'autocompact_buffer',
    (t) => t('chat.contextUsage.categories.autocompactBuffer', 'Autocompact buffer')
  ],
  ['compact_buffer', (t) => t('chat.contextUsage.categories.compactBuffer', 'Compact buffer')],
  ['free_space', (t) => t('chat.contextUsage.categories.freeSpace', 'Free space')]
])

/** Deferred rows sit outside the window, so they show tokens rather than a share of it. */
function ContextUsageRows({
  rows
}: {
  rows: ReturnType<typeof keyContextUsageRows>
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  if (rows.length === 0) {
    return null
  }
  return (
    <ListGroup style={styles.breakdown}>
      {rows.map(({ key, row }) => {
        const name = (row.id ? CATEGORY_LABELS.get(row.id)?.(t) : undefined) ?? row.name
        const value = row.deferred ? formatContextTokenCount(row.tokens) : `${row.percentage}%`
        return (
          <ListRow
            key={key}
            title={name}
            value={value}
            compactText
            accessible
            accessibilityLabel={`${name}, ${value}`}
          />
        )
      })}
    </ListGroup>
  )
}

/** The options sheet's Context page: the share used with its bar and Compact, then the provider's breakdown. */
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
  const used = t('chat.contextUsage.used', '{{percent}}% used', {
    percent: String(Math.round(filled))
  })
  const rows = keyContextUsageRows(usage.rows)
  const inGroup = (group: ReturnType<typeof contextUsageRowGroup>): typeof rows =>
    rows.filter(({ row }) => contextUsageRowGroup(row) === group)
  const deferred = inGroup('deferred')
  return (
    <>
      <ListGroup>
        <ListRow
          title={used}
          // The counts sit at the line's end, so a narrow row or large text wraps them rather than cutting them.
          wrapTitle
          titleLines={2}
          titleContent={
            tokens ? (
              <>
                {used}
                <Text style={styles.tokens}>{` · ${tokens.used}/${tokens.window}`}</Text>
              </>
            ) : undefined
          }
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
      <ContextUsageRows rows={inGroup('used')} />
      {/* Not part of the used share above, so apart from the rows that are. */}
      <ContextUsageRows rows={[...inGroup('reserved'), ...inGroup('free')]} />
      <ContextUsageRows rows={deferred} />
      {deferred.length > 0 ? (
        <Text style={styles.caption}>
          {t('chat.contextUsage.deferredNote', 'Loaded on demand. Not counted in the used total.')}
        </Text>
      ) : null}
      {usage.estimated ? (
        <Text style={styles.caption}>
          {t('chat.contextUsage.estimated', 'Estimated from the last response.')}
        </Text>
      ) : null}
    </>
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
  },
  tokens: { color: colors.textSecondary },
  breakdown: { marginTop: spacing.lg },
  caption: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingTop: spacing.sm
  }
}))
