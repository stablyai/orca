import { useRef, type RefObject } from 'react'
import { ActivityIndicator, Pressable, Text, View, type HostInstance } from 'react-native'
import { Plus } from 'lucide-react-native'
import { summarizeBotPreview } from '../../../src/shared/bots/bot-collapsed-preview'
import type {
  BotsListEndLine,
  OfflineBotHost,
  Section
} from '../worktree/workspace-list/workspace-list-types'
import { pressedStyle, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SectionHeader } from '../components/list/ListGroup'
import { AgentSpinner } from '../agents/presentation/AgentSpinner'
import { useSharedNow } from '../hooks/use-now'
import { MobileBotNeedsYouCount } from './MobileBotRowBadges'
import { mobileBotRowNeedsYou } from './mobile-bot-row-line'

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
  const action = onNew ? (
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
  return (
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

// Where a bot row's name starts: its padding, the 32 pt picture and its gap.
const BOT_ROW_TEXT_INSET = spacing.lg + 32 + spacing.md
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
  end: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    gap: spacing.md
  },
  endUnderRows: { paddingLeft: BOT_ROW_TEXT_INSET },
  endLine: { ...type.footnote, color: colors.textSecondary },
  endLink: { color: colors.accentBlue },
  // A quiet row under the bots: its words start where their names do, and it presses like a row.
  showMore: {
    minHeight: 44,
    justifyContent: 'center',
    paddingLeft: BOT_ROW_TEXT_INSET,
    paddingRight: spacing.lg
  },
  showMorePressed: { backgroundColor: colors.translucentFill },
  showMoreText: { ...type.footnote, color: colors.textSecondary }
}))
