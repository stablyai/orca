import { useRef, type RefObject } from 'react'
import { ActivityIndicator, Pressable, Text, View, type HostInstance } from 'react-native'
import { ChevronDown, Plus, Star } from 'lucide-react-native'
import { MobileBotFavoritesNotice } from './MobileBotFavoriteControls'
import { summarizeBotPreview } from '../../../src/shared/bots/bot-collapsed-preview'
import type {
  BotsListEndLine,
  Section,
  WorktreeRowView
} from '../worktree/workspace-list/workspace-list-types'
import { pressedStyle, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SectionHeader } from '../components/list/ListGroup'
import { DisclosureChevron } from '../components/list/DisclosureChevron'
import { AgentSpinner } from '../agents/presentation/AgentSpinner'
import { useSharedNow } from '../hooks/use-now'
import { MobileBotNeedsYouCount } from './MobileBotRowBadges'
import { MobileBotAvatar } from './MobileBotAvatar'
import { mobileBotRowNeedsYou } from './mobile-bot-row-line'

/** The Bots section's header: the same header as a project's, with "+" before its chevron. */
export function MobileBotsSectionHeader({
  section,
  collapsed: savedCollapsed,
  pending,
  onToggle,
  onFavoritesOnly,
  onNew
}: {
  section: Section
  collapsed: boolean
  pending: boolean
  onToggle: () => void
  onFavoritesOnly: (only: boolean) => void
  /** Gets the "+" so a menu can drop from it. */
  onNew: ((anchor: RefObject<HostInstance | null>) => void) | null
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const now = useSharedNow(30_000)
  const addRef = useRef<HostInstance | null>(null)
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
  const trailing =
    pending || mark ? (
      <>
        {pending ? <ActivityIndicator size="small" color={colors.textMuted} /> : null}
        {mark}
      </>
    ) : undefined
  // Outside the header's toggle, so VoiceOver reaches it as its own button.
  const add = onNew ? (
    <Pressable
      ref={addRef}
      onPress={() => onNew(addRef)}
      accessibilityRole="button"
      accessibilityLabel={t('bots.new.title', 'New bot')}
      style={({ pressed }) => [styles.add, pressed && pressedStyle]}
    >
      <Plus size={16} color={colors.textSecondary} />
    </Pressable>
  ) : undefined
  const favorites = section.botFavorites
  const action = favorites ? (
    <View style={styles.actions}>
      <Pressable
        onPress={() => onFavoritesOnly(!favorites.only)}
        accessibilityRole="button"
        accessibilityLabel={
          favorites.only
            ? t('bots.favorites.all', 'Show all bots')
            : t('bots.favorites.only', 'Show favorites only')
        }
        accessibilityState={{ selected: favorites.only }}
        style={({ pressed }) => [styles.filter, pressed && pressedStyle]}
      >
        <Star
          size={16}
          color={favorites.only ? colors.accentBlue : colors.textSecondary}
          fill={favorites.only ? colors.accentBlue : 'none'}
        />
      </Pressable>
      {add}
    </View>
  ) : (
    add
  )
  return (
    <>
      <SectionHeader
        title={t('bots.section.title', 'Bots')}
        count={count > 0 ? count : undefined}
        trailing={trailing}
        action={action}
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
        // A list with no bot has nothing to fold.
        expanded={canCollapse ? !collapsed : undefined}
        onToggle={canCollapse ? onToggle : undefined}
      />
      {!collapsed && favorites && favorites.hiddenAttention > 0 ? (
        <MobileBotFavoritesNotice
          total={favorites.hiddenAttention}
          onPress={() => onFavoritesOnly(false)}
        />
      ) : null}
    </>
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
      style={({ pressed }) => [styles.showMore, pressed && styles.showMorePressed]}
    >
      <Text style={styles.showMoreText}>
        {t('bots.list.showMore', 'Show {{count}} more', { count: hidden })}
      </Text>
    </Pressable>
  )
}

/** The Paused section after the active bots: its title and count with the chevron after them; folded,
 *  a few faces and what they need. */
export function MobileBotsPausedHeader({
  facts,
  onToggle
}: {
  facts: NonNullable<WorktreeRowView['botsPaused']>
  onToggle: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const now = useSharedNow(30_000)
  const needsYou = facts.open
    ? 0
    : facts.needs.reduce(
        (sum, needs) => sum + mobileBotRowNeedsYou(needs.line, needs.agents, now),
        0
      )
  const title = t('bots.list.paused', 'Paused')
  return (
    <Pressable
      onPress={onToggle}
      accessibilityRole="button"
      accessibilityLabel={t(
        'bots.list.pausedSummary',
        '{{title}}, {{count}} bots, {{attention}} need you',
        {
          title,
          count: facts.count,
          attention: needsYou
        }
      )}
      accessibilityState={{ expanded: facts.open }}
      style={({ pressed }) => [styles.paused, pressed && styles.pausedPressed]}
    >
      <Text style={styles.pausedTitle} numberOfLines={1}>
        {title}
      </Text>
      <Text style={styles.pausedCount}>{facts.count}</Text>
      <DisclosureChevron expanded={facts.open} collapsedDeg={-90} expandedDeg={0}>
        <ChevronDown size={15} color={colors.textMuted} strokeWidth={2.2} />
      </DisclosureChevron>
      <View style={styles.spacer} />
      {facts.open ? null : (
        <>
          <View style={styles.faces}>
            {facts.faces.map(({ id, avatar }, index) => (
              <View key={id} style={[styles.face, index > 0 && styles.faceOverlap]}>
                <MobileBotAvatar avatar={avatar} size={PAUSED_FACE} />
              </View>
            ))}
          </View>
          {needsYou > 0 ? <MobileBotNeedsYouCount count={needsYou} /> : null}
        </>
      )}
    </Pressable>
  )
}

const PAUSED_FACE = 18

// Where a bot row's name starts: its padding, the 32 pt picture and its gap.
const BOT_ROW_TEXT_INSET = spacing.lg + 32 + spacing.md
// A 44 pt target around the 18 pt header line that leaves the header's height alone.
const ADD_TARGET = 44
const ADD_OVERHANG = -(ADD_TARGET - type.sectionHeader.lineHeight) / 2

const stylesSheet = themedStyleSheet((colors) => ({
  actions: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  filter: {
    width: ADD_TARGET,
    height: ADD_TARGET,
    marginVertical: ADD_OVERHANG,
    alignItems: 'center',
    justifyContent: 'center'
  },
  // Pulled in at the sides, so the drawn "+" sits 12 pt from the chevron.
  add: {
    width: ADD_TARGET,
    height: ADD_TARGET,
    marginVertical: ADD_OVERHANG,
    marginHorizontal: -spacing.sm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  end: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    gap: spacing.md
  },
  endUnderRows: { paddingLeft: BOT_ROW_TEXT_INSET },
  endLine: { ...type.footnote, color: colors.textSecondary },
  // A quiet row under the bots: its words start where their names do, and it presses like a row.
  showMore: {
    minHeight: 44,
    justifyContent: 'center',
    paddingLeft: BOT_ROW_TEXT_INSET,
    paddingRight: spacing.lg
  },
  showMorePressed: { backgroundColor: colors.translucentFill },
  showMoreText: { ...type.footnote, color: colors.textSecondary },
  // Set apart from the bots above by space alone; its words start where the Bots header's do.
  paused: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    minHeight: 44,
    marginTop: spacing.sm,
    paddingHorizontal: spacing.lg
  },
  pausedPressed: { backgroundColor: colors.translucentFill },
  pausedTitle: { ...type.sectionHeader, color: colors.textSecondary, flexShrink: 1 },
  pausedCount: { ...type.footnote, color: colors.textMuted, fontVariant: ['tabular-nums'] },
  spacer: { flex: 1 },
  faces: { flexDirection: 'row' },
  // A ring in the list's colour keeps the overlapping faces apart.
  face: { borderWidth: 2, borderColor: colors.bgBase, borderRadius: PAUSED_FACE / 4 + 2 },
  faceOverlap: { marginLeft: -6 }
}))
