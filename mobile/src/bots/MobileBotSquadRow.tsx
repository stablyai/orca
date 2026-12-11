import { Pressable, Text, View } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import { DisclosureChevron } from '../components/list/DisclosureChevron'
import { AgentSpinner } from '../agents/presentation/AgentSpinner'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { MobileBotNeedsYouCount } from './MobileBotRowBadges'

export type MobileBotSquadRowFacts = {
  squadId: string
  hostKey: string
  name: string
  folded: boolean
  memberCount: number
  workingCount: number
  attentionCount: number
  unreadCount: number
}

export function MobileBotSquadRow({
  facts,
  divider,
  onToggle
}: {
  facts: MobileBotSquadRowFacts
  divider: boolean
  onToggle: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const label = facts.folded
    ? t('bots.squads.expand', 'Expand {{name}}', { name: facts.name })
    : t('bots.squads.collapse', 'Collapse {{name}}', { name: facts.name })

  return (
    <Pressable
      onPress={onToggle}
      accessibilityRole="button"
      accessibilityState={{ expanded: !facts.folded }}
      aria-expanded={!facts.folded}
      accessibilityLabel={label}
      style={({ pressed }) => [styles.row, divider && styles.divider, pressed && styles.pressed]}
    >
      <View style={styles.chevron}>
        <DisclosureChevron expanded={!facts.folded} collapsedDeg={0} expandedDeg={90}>
          <ChevronRight size={12} color={colors.textMuted} />
        </DisclosureChevron>
      </View>
      <Text numberOfLines={1} style={styles.name}>
        {facts.name}
      </Text>
      <Text style={styles.count}>{facts.memberCount}</Text>
      {facts.folded ? (
        <View style={styles.badges}>
          {facts.attentionCount > 0 ? (
            <MobileBotNeedsYouCount count={facts.attentionCount} />
          ) : null}
          {facts.workingCount > 0 ? <AgentSpinner status="working" /> : null}
          {facts.unreadCount > 0 && facts.attentionCount === 0 ? (
            <View
              style={styles.unreadDot}
              accessible
              accessibilityRole="image"
              accessibilityLabel={t('bots.squads.unreadCount', '{{count}} unread', {
                count: facts.unreadCount
              })}
            />
          ) : null}
        </View>
      ) : null}
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    gap: spacing.xs
  },
  divider: {
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle
  },
  pressed: {
    backgroundColor: colors.translucentFill
  },
  chevron: {
    width: 16,
    alignItems: 'center',
    justifyContent: 'center'
  },
  name: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: '600',
    color: colors.textSecondary
  },
  count: {
    fontSize: 12,
    color: colors.textMuted,
    marginRight: 'auto'
  },
  badges: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs
  },
  unreadDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.textSecondary
  }
}))
