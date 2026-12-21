import { ChevronRight } from 'lucide-react-native'
import { memo, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { rowNeedsYou, type AgentListRow } from '../agents/agent-list-rows'
import { MobileAgentListRow, type AgentListRowHandlers } from '../agents/MobileAgentListRows'
import type { FeedLine } from '../agents/MobileAgentSimpleRowContent'
import { feedAskLine } from './feed-ask-line'
import { MobileHomeBotAskRow } from './bots/MobileHomeBotAskRow'
import { botTileState } from './bots/MobileHomeBotStrip'
import type { HomeBotRow } from './bots/home-bot-row-views'
import { LIST_LEADING_SLOT } from '../components/list/ListRow'
import type { HostProfile } from '../host-catalog/host-profile'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { MobileHomeSectionHeading } from './MobileHomeSectionHeading'

// Enough to see what's running without pushing Computers off the first screen; Sessions has the rest.
export const FEED_WORKING_SHOWN = 3
const FEED_ASKS_SHOWN = 5
const noToggle = () => {}

/**
 * Feed's agents: what waits on you, with what it asks, then what's working and where. Bots' chats are
 * among them as any agent is, and a bot waiting on you for anything else gets its own row. With nothing waiting, one line says so; finished work is in Sessions.
 */
export const MobileHomeFeedAgents = memo(function MobileHomeFeedAgents(props: {
  rows: readonly AgentListRow[]
  hosts: readonly HostProfile[]
  handlers: AgentListRowHandlers
  /** A computer's first read is still out. */
  pending: boolean
  /** Stands in for the rows not in yet while pending. */
  placeholder: ReactNode
  /** No section sits above it. */
  first: boolean
  onSeeAll: () => void
  /** Bots that need you; one whose own chat already asks is shown by that chat's row. */
  bots: readonly HomeBotRow[]
  onOpenBot: (row: HomeBotRow) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const asks = props.rows.filter(rowNeedsYou)
  const askingBots = new Set(asks.flatMap((agent) => (agent.entry.bot ? [agent.entry.bot.id] : [])))
  // Every orange bot in the strip has a row here: its items or access requests, when its chat isn't asking.
  const botAsks = props.bots.filter(
    (bot) => botTileState(bot) === 'ask' && !(bot.kind === 'bot' && askingBots.has(bot.bot.id))
  )
  const waiting = [
    ...asks.map((agent) => ({ at: agent.timeAt, agent, bot: null })),
    ...botAsks.map((bot) => ({ at: bot.activityAt, agent: null, bot }))
  ].sort((a, b) => b.at - a.at)
  const working = props.rows.filter((row) => !rowNeedsYou(row))
  const hostById = new Map(props.hosts.map((host) => [host.id, host]))
  const nameDesktop = props.hosts.length > 1
  const row = (agent: AgentListRow, feedLine: FeedLine) => (
    <MobileAgentListRow
      key={agent.key}
      row={agent}
      host={hostById.get(agent.hostId) ?? null}
      footer="workspace"
      nameDesktop={nameDesktop}
      onToggleWorkers={noToggle}
      handlers={props.handlers}
      staleStateEmpty
      visibilityKey={agent.key}
      simple
      feedLine={feedLine}
    />
  )
  const hidden =
    Math.max(0, waiting.length - FEED_ASKS_SHOWN) + Math.max(0, working.length - FEED_WORKING_SHOWN)
  if (props.pending && props.rows.length === 0) {
    return <>{props.placeholder}</>
  }
  return (
    <>
      {waiting.length > 0 ? (
        <>
          <MobileHomeSectionHeading
            prominent
            title={t('agents.sections.needsYou', 'Needs you')}
            badge={{
              count: waiting.length,
              label:
                waiting.length === 1
                  ? t('agents.sections.needYouCount_one', '{{count}} needs you', { count: 1 })
                  : t('agents.sections.needYouCount_other', '{{count}} need you', {
                      count: waiting.length
                    })
            }}
            first={props.first}
          />
          {waiting
            .slice(0, FEED_ASKS_SHOWN)
            .map((entry) =>
              entry.agent ? (
                row(entry.agent, { ask: feedAskLine(entry.agent.entry.agent, t) })
              ) : (
                <MobileHomeBotAskRow key={entry.bot.key} row={entry.bot} onOpen={props.onOpenBot} />
              )
            )}
        </>
      ) : props.pending ? null : (
        <View style={styles.calm}>
          <Text style={styles.calmTitle}>
            {t('home.feed.nothingNeedsYou', 'Nothing needs you')}
          </Text>
          <Text style={styles.calmDetail}>
            {t('home.feed.finishedInSessions', 'Finished work is in Sessions.')}
          </Text>
        </View>
      )}
      {working.length > 0 ? (
        <>
          <MobileHomeSectionHeading
            prominent
            title={t('agents.sections.working', 'Working')}
            first={false}
          />
          {working.slice(0, FEED_WORKING_SHOWN).map((agent) => row(agent, 'place'))}
        </>
      ) : null}
      {hidden > 0 ? <MoreInSessions count={hidden} onPress={props.onSeeAll} /> : null}
      {props.pending ? props.placeholder : null}
    </>
  )
})

function MoreInSessions(props: { count: number; onPress: () => void }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      style={({ pressed }) => [styles.more, pressed && styles.pressed]}
    >
      <View style={styles.lane}>
        <ChevronRight size={16} color={colors.textMuted} />
      </View>
      <Text style={styles.moreText}>
        {t('home.feed.moreInSessions', '{{count}} more in Sessions', { count: props.count })}
      </Text>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  calm: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xs,
    gap: 2
  },
  calmTitle: { ...type.detailTitle, color: colors.textPrimary },
  calmDetail: { ...type.rowSubtitle, color: colors.textMuted },
  more: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 44,
    paddingHorizontal: spacing.lg
  },
  pressed: { backgroundColor: colors.translucentFill },
  lane: { width: LIST_LEADING_SLOT, alignItems: 'center', justifyContent: 'center' },
  moreText: { ...type.rowSubtitle, color: colors.textSecondary }
}))
