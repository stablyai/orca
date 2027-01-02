import { useRef, type RefObject } from 'react'
import { ActivityIndicator, Platform, Pressable, Text, View, type HostInstance } from 'react-native'
import { ChevronDown, Plus } from 'lucide-react-native'
import { summarizeBotPreview } from '#shared/bots/sidebar/bot-collapsed-preview'
import type {
  BotsListEndLine,
  OfflineBotHost,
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
import { agentRowStateDecaysAfter } from '#shared/agent-status/presentation/agent-row-decay-state'
import { useSharedNowSnapshot } from '../hooks/use-now'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { MobileBotNeedsYouCount } from './MobileBotRowBadges'
import { BOT_LANE } from './avatars/BotFace'
import { MobileBotAvatar } from './avatars/MobileBotAvatar'
import { mobileBotRowNeedsYou } from './mobile-bot-row-line'

function useNeedsYouCount(needs: NonNullable<WorktreeRowView['botsPaused']>['needs']) {
  const canExpire = needs.some(({ agents }) =>
    agents.some(
      (row) =>
        (row.state === 'blocked' || row.state === 'waiting') &&
        agentRowStateDecaysAfter(row) !== undefined
    )
  )
  return useSharedNowSnapshot(
    30_000,
    (now) =>
      needs.reduce((sum, fact) => sum + mobileBotRowNeedsYou(fact.line, fact.agents, now), 0),
    canExpire
  )
}

/** The Bots section's header: the same header as a project's, with "+" before its chevron. */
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
  /** Gets the "+" so a menu can drop from it. */
  onNew: ((anchor: RefObject<HostInstance | null>) => void) | null
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const reducedMotion = useReduceMotion()
  const addRef = useRef<HostInstance | null>(null)
  const facts = section.botPreview ?? []
  const count = section.count ?? facts.length
  const loading = section.loading === true
  const busy = pending || loading
  const canCollapse = count > 0
  const collapsed = canCollapse && savedCollapsed
  const preview = summarizeBotPreview(facts)
  // Folded, the rows' own Needs you counts add up here; else whether any works. Unfolded, the rows say it.
  const needsYou = useNeedsYouCount(facts.map((bot) => bot.needs))
  const mark = !collapsed ? null : needsYou > 0 ? (
    <MobileBotNeedsYouCount count={needsYou} />
  ) : preview.working > 0 ? (
    <AgentSpinner status="working" />
  ) : null
  const indicator = busy ? (
    reducedMotion ? (
      <Text style={styles.loadingLabel}>{t('bots.section.loadingShort', 'Loading…')}</Text>
    ) : (
      <View style={styles.spinnerSlot}>
        <ActivityIndicator
          size={Platform.OS === 'ios' ? 'small' : SPINNER_SIZE}
          color={colors.textMuted}
          style={Platform.OS === 'ios' ? styles.iosSpinner : undefined}
        />
      </View>
    )
  ) : null
  // Outside the header's toggle, so VoiceOver reaches it as its own button.
  const action = onNew ? (
    <Pressable
      ref={addRef}
      onPress={() => onNew(addRef)}
      accessibilityRole="button"
      accessibilityLabel={t('bots.new.title', 'New bot')}
      style={({ pressed }) => [styles.add, pressed && pressedStyle]}
    >
      <Plus size={HEADER_ICON_SIZE} color={colors.textSecondary} />
    </Pressable>
  ) : undefined
  const summaryLabel = t(
    'bots.section.summary',
    '{{title}}, {{total}} bots, {{attention}} need you, {{unread}} unread, {{working}} working',
    {
      title: section.title,
      total: preview.total,
      attention: needsYou,
      unread: preview.unread,
      working: preview.working,
      // Only picks the plural form; the text has no {{count}}.
      count: needsYou,
      defaultValue_one:
        '{{title}}, {{total}} bots, {{attention}} needs you, {{unread}} unread, {{working}} working'
    }
  )
  const loadingStatus = t('bots.section.loadingStatus', 'Loading bots…')
  const accessibilityLabel = loading
    ? count > 0
      ? `${summaryLabel}, ${loadingStatus}`
      : loadingStatus
    : summaryLabel
  return (
    <SectionHeader
      title={t('bots.section.title', 'Bots')}
      variant="prominent"
      titleAccessory={indicator}
      trailing={mark}
      action={action}
      accessibilityLabel={accessibilityLabel}
      // A list with no bot has nothing to fold.
      expanded={canCollapse ? !collapsed : undefined}
      onToggle={canCollapse ? onToggle : undefined}
    />
  )
}

/** Quiet lines after the last bot: no bots yet, or a computer whose bots can't list. */
export function MobileBotsListEnd({
  lines,
  underRows,
  onManageHosts
}: {
  lines: readonly BotsListEndLine[]
  /** Under bot rows, the lines start where their names do; else where the header's title does. */
  underRows: boolean
  /** Opens a line's down servers, to remove or look back at; absent, their lines only say so. */
  onManageHosts?: (hosts: readonly OfflineBotHost[]) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={[styles.end, underRows && styles.endUnderRows]}>
      {lines.map((line) => {
        const hosts = line.offlineHosts
        if (!hosts || !onManageHosts) {
          return (
            <Text key={line.key} style={styles.endLine}>
              {line.text}
            </Text>
          )
        }
        return (
          <Pressable
            key={line.key}
            onPress={() => onManageHosts(hosts)}
            accessibilityRole="button"
            accessibilityHint={t('bots.offlineHosts.manageHint', 'Lists them to remove or review')}
            // A 44 pt target around the footnote line that leaves the lines' spacing alone.
            hitSlop={END_ACTION_SLOP}
            style={({ pressed }) => pressed && pressedStyle}
          >
            <Text style={styles.endLine}>
              {line.text}{' '}
              <Text style={styles.endLink}>{t('bots.offlineHosts.manage', 'Manage')}</Text>
            </Text>
          </Pressable>
        )
      })}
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
  const needsYou = useNeedsYouCount(facts.open ? [] : facts.needs)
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
      aria-expanded={facts.open}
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
                <MobileBotAvatar avatar={avatar} size={PAUSED_FACE} circular />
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
const HEADER_ICON_SIZE = 16
const SPINNER_SIZE = 14

// Where a bot row's name starts: its padding, its face's lane and the gap.
const BOT_ROW_TEXT_INSET = spacing.lg + BOT_LANE + spacing.md
const END_ACTION_SLOP = { top: 12, bottom: 12 }
// A 44 pt target around the 18 pt header line that leaves the header's height alone.
const ADD_TARGET = 44
const ADD_OVERHANG = -(ADD_TARGET - type.sectionHeader.lineHeight) / 2

const stylesSheet = themedStyleSheet((colors) => ({
  // Pulled in at the sides, so the drawn "+" sits 12 pt from the chevron.
  add: {
    width: ADD_TARGET,
    height: ADD_TARGET,
    marginVertical: ADD_OVERHANG,
    marginHorizontal: -spacing.sm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  spinnerSlot: {
    alignSelf: 'center',
    width: SPINNER_SIZE,
    height: SPINNER_SIZE,
    alignItems: 'center',
    justifyContent: 'center'
  },
  iosSpinner: { transform: [{ scale: SPINNER_SIZE / 20 }] },
  end: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    gap: spacing.md
  },
  endUnderRows: { paddingLeft: BOT_ROW_TEXT_INSET },
  endLine: { ...type.footnote, color: colors.textSecondary },
  endLink: { color: colors.accentBlue },
  loadingLabel: { ...type.footnote, color: colors.textMuted, alignSelf: 'center', flexShrink: 1 },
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
  face: { borderWidth: 2, borderColor: colors.bgBase, borderRadius: PAUSED_FACE },
  faceOverlap: { marginLeft: -6 }
}))
