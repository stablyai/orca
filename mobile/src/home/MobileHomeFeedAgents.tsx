import { ChevronRight } from 'lucide-react-native'
import { memo, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { accessRequestPerson } from '../../../src/shared/bots/bot-access-request'
import { botItemPaneKey } from '../../../src/shared/bots/bot-notification-pane-keys'
import { rowNeedsYou, type AgentListRow } from '../agents/agent-list-rows'
import { MobileAgentListRow, type AgentListRowHandlers } from '../agents/MobileAgentListRows'
import type { FeedLine } from '../agents/MobileAgentSimpleRowContent'
import { useOpenBotHome } from '../bots/use-open-bot-home'
import { LIST_LEADING_SLOT } from '../components/list/ListRow'
import type { HostProfile } from '../host-catalog/host-profile'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { formatTimeAgo } from '../worktree/agent-lineage/agent-row-display'
import { MobileHomeFeedAskRow } from './MobileHomeFeedAskRow'
import { feedAskRows, type FeedAskRow } from './feed-ask-rows'
import type { HomeBotRow } from './bots/home-bot-row-views'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { MobileBotAvatar } from '../bots/MobileBotAvatar'
import { mobileBotAvatarSource } from '../bots/host-bot-row-facts'
import { MobileHomeSectionHeading } from './MobileHomeSectionHeading'
import type { FeedAsk } from './use-feed-asks'

// Enough to see what's running without pushing Computers off the first screen; Sessions has the rest.
export const FEED_WORKING_SHOWN = 3
// One line each, so a glance holds them; Activity lists the rest.
const FEED_ASKS_SHOWN = 3
const noToggle = () => {}

/**
 * Feed's agents: one row per thing waiting on you, each saying what (a chat's ask, an item's question,
 * someone asking to use a bot), then what's working and where. With nothing waiting, one line says so;
 * finished work is in Sessions.
 */
export const MobileHomeFeedAgents = memo(function MobileHomeFeedAgents(props: {
  rows: readonly AgentListRow[]
  asks: readonly FeedAsk[]
  hosts: readonly HostProfile[]
  handlers: AgentListRowHandlers
  /** A computer's first read is still out. */
  pending: boolean
  /** Stands in for the rows not in yet while pending. */
  placeholder: ReactNode
  /** No section sits above it. */
  first: boolean
  now: number
  onSeeAll: () => void
  /** Activity lists every ask; Feed shows the newest few. */
  onSeeAllAsks: () => void
  /** Home's bots, to group each bot's asks on one line. */
  bots: readonly HomeBotRow[]
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const openBotHome = useOpenBotHome({ standalone: true })
  const { asks } = props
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
  // What a waiting thing says, in one line: an item's question, a request, a chat's ask.
  const askText = (ask: FeedAsk) =>
    ask.kind === 'agent'
      ? ask.ask
      : ask.kind === 'item'
        ? ask.question
        : t('activity.access.title', '{{person}} wants to ask {{bot}}', {
            person: accessRequestPerson(ask.request),
            bot: ask.bot.title
          })
  const openAsk = (ask: FeedAsk) =>
    ask.kind === 'agent'
      ? props.handlers.onOpen(ask.row)
      : ask.kind === 'item'
        ? openBotHome(ask.bot, ask.bot.bot, {
            paneKey: botItemPaneKey(ask.item.uid),
            itemOnly: true
          })
        : openBotHome(ask.bot, ask.bot.bot, {
            accessRequestId: ask.request.requestId,
            itemOnly: true
          })
  const askRow = (line: FeedAskRow) => {
    const age = formatTimeAgo(line.at, props.now, t)
    if (line.kind === 'agent') {
      // A plain chat is known by its workspace; what it asks follows, muted.
      const { row: agent } = line.ask
      const ask = askText(line.ask)
      const where = agent.entry.workspaceName
      return (
        <MobileHomeFeedAskRow
          key={line.key}
          leading={
            agent.entry.agent.agentType ? (
              <MobileAgentIcon agentId={agent.entry.agent.agentType} size={16} />
            ) : null
          }
          text={where}
          note={ask}
          age={age}
          accessibilityLabel={[where, ask, age].join(', ')}
          onPress={() => openAsk(line.ask)}
        />
      )
    }
    const { bot, first, more } = line
    const text = askText(first)
    const note = more > 0 ? `+${more}` : undefined
    return (
      <MobileHomeFeedAskRow
        key={line.key}
        leading={
          <MobileBotAvatar
            avatar={mobileBotAvatarSource(bot.bot, bot.computerKey)}
            size={22}
            circular
          />
        }
        text={text}
        note={note}
        age={age}
        accessibilityLabel={[bot.title, text, note, age].filter(Boolean).join(', ')}
        // Several asks: the bot's Items list, where all of them are; one: straight to it.
        onPress={() => (more > 0 ? openBotHome(bot, bot.bot, { itemsList: true }) : openAsk(first))}
      />
    )
  }
  const lines = feedAskRows(asks, props.bots)
  const moreAsks = lines.length - FEED_ASKS_SHOWN
  const moreWorking = working.length - FEED_WORKING_SHOWN
  if (props.pending && props.rows.length === 0 && asks.length === 0) {
    return <>{props.placeholder}</>
  }
  return (
    <>
      {asks.length > 0 ? (
        <>
          <MobileHomeSectionHeading
            prominent
            title={t('agents.sections.needsYou', 'Needs you')}
            badge={{
              count: asks.length,
              label:
                asks.length === 1
                  ? t('agents.sections.needYouCount_one', '{{count}} needs you', { count: 1 })
                  : t('agents.sections.needYouCount_other', '{{count}} need you', {
                      count: asks.length
                    })
            }}
            first={props.first}
          />
          {lines.slice(0, FEED_ASKS_SHOWN).map(askRow)}
          {moreAsks > 0 ? (
            <MoreRow
              label={t('home.feed.moreWaiting', '{{count}} more waiting', { count: moreAsks })}
              onPress={props.onSeeAllAsks}
            />
          ) : null}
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
          {moreWorking > 0 ? (
            <MoreRow
              label={t('home.feed.moreInSessions', '{{count}} more in Sessions', {
                count: moreWorking
              })}
              onPress={props.onSeeAll}
            />
          ) : null}
        </>
      ) : null}
      {props.pending ? props.placeholder : null}
    </>
  )
})

function MoreRow(props: { label: string; onPress: () => void }) {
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
      <Text style={styles.moreText}>{props.label}</Text>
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
