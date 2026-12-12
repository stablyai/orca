import { ChevronRight, Folder } from 'lucide-react-native'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { AgentSpinner } from '../agents/presentation/AgentSpinner'
import { DisclosureChevron } from '../components/list/DisclosureChevron'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { MobileBotFolderRowFacts } from './host-bot-row-facts'
import { mobileBotTreeInset } from './mobile-bot-tree-depth'
import { MobileBotNeedsYouCount } from './MobileBotRowBadges'

export function MobileBotFolderRow({
  facts,
  depth,
  divider,
  onToggle
}: {
  facts: MobileBotFolderRowFacts
  depth: number
  divider: boolean
  onToggle: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const label = facts.expanded
    ? t('bots.folders.collapse', 'Collapse {{name}}', { name: facts.name })
    : t('bots.folders.expand', 'Expand {{name}}', { name: facts.name })
  return (
    <Pressable
      onPress={facts.hasChildren ? onToggle : undefined}
      disabled={!facts.hasChildren}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: facts.expanded }}
      aria-expanded={facts.expanded}
      style={({ pressed }) => [styles.press, pressed && styles.pressed]}
    >
      {divider ? <View style={styles.divider} /> : null}
      <View style={[styles.row, { paddingLeft: mobileBotTreeInset(depth) }]}>
        <View style={styles.chevron}>
          {facts.hasChildren ? (
            <DisclosureChevron expanded={facts.expanded} collapsedDeg={0} expandedDeg={90}>
              <ChevronRight size={12} color={colors.textMuted} />
            </DisclosureChevron>
          ) : null}
        </View>
        <Folder size={16} color={colors.textSecondary} />
        <Text numberOfLines={1} style={styles.name}>
          {facts.name}
        </Text>
        {facts.memberCount > 0 ? <Text style={styles.count}>{facts.memberCount}</Text> : null}
        {!facts.expanded ? (
          <View style={styles.badges}>
            {facts.attentionCount > 0 ? (
              <MobileBotNeedsYouCount count={facts.attentionCount} />
            ) : null}
            {facts.workingCount > 0 ? (
              <View style={styles.badges}>
                <AgentSpinner status="working" />
                <Text style={styles.count}>{facts.workingCount}</Text>
              </View>
            ) : null}
            {facts.unreadCount > 0 && facts.attentionCount === 0 ? (
              <View
                style={styles.unreadDot}
                accessible
                accessibilityRole="image"
                accessibilityLabel={t('bots.folders.unreadCount', '{{count}} unread', {
                  count: facts.unreadCount
                })}
              />
            ) : null}
          </View>
        ) : null}
      </View>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  press: { minHeight: 44 },
  row: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingRight: spacing.lg
  },
  divider: {
    position: 'absolute',
    top: 0,
    right: 0,
    left: spacing.lg,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator
  },
  chevron: { width: 16, alignItems: 'center', justifyContent: 'center' },
  name: {
    ...type.sectionHeader,
    flex: 1,
    fontWeight: '600',
    color: colors.textSecondary
  },
  count: {
    ...type.meta,
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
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
  },
  pressed: { backgroundColor: colors.translucentFill }
}))
