import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { ChevronRight, Plus } from 'lucide-react-native'
import { summarizeBotPreview } from '../../../src/shared/bots/bot-collapsed-preview'
import type { BotsListEndLine, Section } from '../worktree/workspace-list/workspace-list-types'
import { pressedStyle, spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { DisclosureChevron } from '../components/list/DisclosureChevron'
import { hostScreenStylesSheet } from '../host-screen/host-screen-styles'
import { WORKTREE_ROW_LAYOUT } from '../worktree/row-presentation/worktree-list-row-layout'
import { AgentSpinner } from '../agents/presentation/AgentSpinner'
import { useSharedNow } from '../hooks/use-now'
import { MobileBotNeedsYouCount } from './MobileBotRowBadges'
import { mobileBotRowNeedsYou } from './mobile-bot-row-line'

export function MobileBotsSectionHeader({
  section,
  collapsed: savedCollapsed,
  pending,
  onToggle,
  onNew
}: {
  section: Section
  collapsed: boolean
  pending: boolean
  onToggle: () => void
  onNew: (() => void) | null
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const hostScreenStyles = useThemedStyles(hostScreenStylesSheet)
  const t = useMobileTranslation()
  const now = useSharedNow(30_000)
  const facts = section.botPreview ?? []
  const count = section.count ?? facts.length
  const canCollapse = count > 0
  const collapsed = canCollapse && savedCollapsed
  const preview = summarizeBotPreview(facts)
  // Folded, the rows' own Needs you counts add up here; else whether any works. Unfolded, the rows say it.
  const needsYou = facts.reduce(
    (sum, bot) => sum + mobileBotRowNeedsYou(bot.needs.line, bot.needs.agents, now),
    0
  )
  const mark = !collapsed ? null : needsYou > 0 ? (
    <MobileBotNeedsYouCount count={needsYou} />
  ) : preview.working > 0 ? (
    <AgentSpinner status="working" />
  ) : null
  return (
    <View style={styles.header}>
      <Pressable
        onPress={onToggle}
        disabled={!canCollapse}
        accessibilityRole="button"
        accessibilityState={{ expanded: !collapsed, disabled: !canCollapse }}
        aria-expanded={!collapsed}
        accessibilityLabel={t(
          'bots.section.summary',
          '{{title}}, {{total}} bots, {{attention}} need you, {{unread}} unread, {{working}} working',
          {
            title: section.title,
            total: preview.total,
            attention: needsYou,
            unread: preview.unread,
            working: preview.working
          }
        )}
        style={({ pressed }) => [
          hostScreenStyles.sectionHeader,
          styles.toggle,
          pressed && styles.togglePressed
        ]}
      >
        <View style={hostScreenStyles.sectionChevron}>
          {canCollapse ? (
            <DisclosureChevron expanded={!collapsed} collapsedDeg={0} expandedDeg={90}>
              <ChevronRight size={12} color={colors.textMuted} />
            </DisclosureChevron>
          ) : null}
        </View>
        <Text style={hostScreenStyles.sectionTitle}>{t('bots.section.title', 'Bots')}</Text>
        <View
          style={styles.countSlot}
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {count > 0 ? <Text style={hostScreenStyles.sectionCount}>{count}</Text> : null}
        </View>
        {pending ? (
          <ActivityIndicator
            size="small"
            color={colors.textMuted}
            style={hostScreenStyles.sectionPendingSpinner}
          />
        ) : null}
        {mark ? <View style={styles.mark}>{mark}</View> : null}
      </Pressable>
      {onNew ? (
        <Pressable
          onPress={onNew}
          accessibilityRole="button"
          accessibilityLabel={t('bots.new.title', 'New bot')}
          hitSlop={spacing.sm}
          style={({ pressed }) => [styles.add, pressed && pressedStyle]}
        >
          <Plus size={16} color={colors.textSecondary} />
        </Pressable>
      ) : null}
    </View>
  )
}

/** Quiet lines after the last bot: no bots yet, or a computer whose bots can't list. */
export function MobileBotsListEnd({
  lines,
  underRows
}: {
  lines: readonly BotsListEndLine[]
  /** Under bot rows, the lines start where their names do; else where the header's title does. */
  underRows: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={[styles.end, underRows && styles.endUnderRows]}>
      {lines.map((line) => (
        <Text key={line.key} style={styles.endLine}>
          {line.text}
        </Text>
      ))}
    </View>
  )
}

/** "Show {n} more" after a long Bots list's first bots, which lists the rest. */
export function MobileBotsShowMore({ hidden, onPress }: { hidden: number; onPress: () => void }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={t('bots.list.showMoreBots', 'Show {{count}} more bots', {
        count: hidden,
        defaultValue_one: 'Show {{count}} more bot'
      })}
      style={({ pressed }) => [styles.showMore, pressed && styles.togglePressed]}
    >
      <Text style={styles.showMoreText}>
        {t('bots.list.showMore', 'Show {{count}} more', { count: hidden })}
      </Text>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  header: { flexDirection: 'row', alignItems: 'center' },
  toggle: { flex: 1, minWidth: 0 },
  togglePressed: { backgroundColor: colors.translucentFill },
  countSlot: { flex: 1 },
  mark: { marginLeft: spacing.sm },
  // The section header's vertical padding puts + on the title's line; 44 pt wide from the edge.
  add: {
    paddingTop: spacing.lg,
    paddingBottom: 6,
    paddingLeft: spacing.md,
    paddingRight: spacing.lg
  },
  end: {
    paddingLeft: WORKTREE_ROW_LAYOUT.textInset,
    paddingRight: spacing.lg,
    paddingVertical: spacing.sm,
    gap: spacing.md
  },
  // A bot row's picture (32) and its gap.
  endUnderRows: { paddingLeft: spacing.lg + 32 + spacing.md },
  endLine: { fontSize: 13, color: colors.textMuted },
  // Starts where the bot rows' pictures do.
  showMore: { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.lg },
  showMoreText: { fontSize: 12, color: colors.textMuted }
}))
