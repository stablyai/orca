import { Pressable, Text, View } from 'react-native'
import { AlertTriangle, ChevronRight, Network } from 'lucide-react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { radii, spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { queuedMessageStylesSheet } from '../input/queued-messages/mobile-native-chat-queued-message-styles'
import {
  stripMobileSwarmMemberPrefix,
  summarizeMobileSwarmCounts,
  type SwarmStatusStripProps
} from './mobile-swarm-board-model'

export type { SwarmStatusStripProps }

/** Compact live Swarm status strip sitting above the mobile composer, matching the goal strip. */
export function MobileSwarmStatusStrip({
  snapshot,
  onOpenBoard,
  onSelectMember
}: SwarmStatusStripProps): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const queuedStyles = useThemedStyles(queuedMessageStylesSheet)
  const t = useMobileTranslation()

  const counts = summarizeMobileSwarmCounts(snapshot)
  const topAttention = snapshot.systemAttention[0] ?? null
  const title = snapshot.title || t('chat.swarm.untitled', 'Swarm')

  const statusParts: string[] = []
  if (counts.active > 0) {
    statusParts.push(t('chat.swarm.activeCount', '{{count}} active', { count: counts.active }))
  }
  if (counts.waiting > 0) {
    statusParts.push(t('chat.swarm.waitingCount', '{{count}} waiting', { count: counts.waiting }))
  }
  if (counts.killed > 0) {
    statusParts.push(t('chat.swarm.killedCount', '{{count}} killed', { count: counts.killed }))
  }
  const summaryText =
    statusParts.join(' · ') ||
    t('chat.swarm.workersCount', '{{count}} workers', { count: counts.totalWorkers })

  return (
    <View style={[queuedStyles.box, queuedStyles.composerTab]} testID="mobile-swarm-status-strip">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${summaryText}`}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
        onPress={() => onOpenBoard(topAttention ? 'overview' : 'board')}
      >
        {counts.active > 0 ? (
          <View style={styles.activeDot} />
        ) : (
          <Network size={14} color={colors.textMuted} strokeWidth={2} />
        )}
        <Text style={styles.title} numberOfLines={1} ellipsizeMode="tail">
          {title}
        </Text>
        <Text style={styles.summary} numberOfLines={1}>
          {summaryText}
        </Text>
        {counts.unread > 0 ? (
          <View style={styles.unreadPill}>
            <Text style={styles.unreadText}>{counts.unread}</Text>
          </View>
        ) : null}
        <ChevronRight size={14} color={colors.textMuted} strokeWidth={2} />
      </Pressable>

      {topAttention ? (
        <Pressable
          accessibilityRole="button"
          style={({ pressed }) => [styles.attentionRow, pressed && styles.pressed]}
          onPress={() => {
            if (onSelectMember && topAttention.conversationId) {
              onSelectMember(topAttention.member, topAttention.conversationId)
            } else {
              onOpenBoard('overview')
            }
          }}
        >
          <AlertTriangle size={13} color={colors.statusAmberText} strokeWidth={2} />
          <Text style={styles.attentionText} numberOfLines={1} ellipsizeMode="tail">
            {topAttention.member}:{' '}
            {stripMobileSwarmMemberPrefix(topAttention.member, topAttention.text)}
          </Text>
        </Pressable>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    minHeight: 34,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md
  },
  activeDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.agentWorking
  },
  title: {
    flex: 1,
    minWidth: 0,
    color: colors.textPrimary,
    fontSize: typography.metaSize,
    fontWeight: '600'
  },
  summary: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    fontVariant: ['tabular-nums']
  },
  unreadPill: {
    minWidth: 20,
    height: 18,
    borderRadius: radii.pill,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.translucentFill
  },
  unreadText: {
    color: colors.textPrimary,
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  attentionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.separator,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs
  },
  attentionText: {
    flex: 1,
    minWidth: 0,
    color: colors.statusAmberText,
    fontSize: typography.metaSize
  },
  pressed: {
    backgroundColor: colors.translucentFill
  }
}))
