import { ChevronRight } from 'lucide-react-native'
import { memo, useMemo, useState, type ReactNode } from 'react'
import { Alert, Pressable, Text, View } from 'react-native'
import { agentRowWorkspaceKey } from '../agents/agent-list-model'
import { rowWorks, type AgentListRow } from '../agents/agent-list-rows'
import { MobileAgentListRow, type AgentListRowHandlers } from '../agents/MobileAgentListRows'
import { RowBoundary } from '../components/feedback/RowBoundary'
import { LIST_LEADING_SLOT } from '../components/list/ListRow'
import { formatOfflineAsOfTime } from '../components/host-connection/offline-as-of-time'
import type { HostProfile } from '../host-catalog/host-profile'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { formatTimeAgo } from '../worktree/agent-lineage/agent-row-display'
import { ListMoves } from '../components/motion/ListMoves'
import { FeedAskSteps, isAskBeside, isBotBeside } from './FeedAskSteps'
import { useShownBeside } from '../navigation/open-beside'
import { MobileHomeFeedAskRow } from './MobileHomeFeedAskRow'
import {
  feedAskHost,
  feedAskNames,
  feedAskRows,
  feedAskText,
  feedAskTitle,
  type FeedAskRow
} from './feed-ask-rows'
import type { HomeBotRow } from './bots/home-bot-row-views'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { mobileAgentHostKey } from '../agents/mobile-agent-host-context'
import { MobileBotAvatar } from '../bots/avatars/MobileBotAvatar'
import { mobileBotAvatarSource } from '../bots/host-bot-row-facts'
import { MobileHomeSectionHeading } from './MobileHomeSectionHeading'
import { FEED_ASKS_SHOWN, type FeedAsk } from './use-feed-asks'
import type { HomeAnswers } from './use-home-answers'
import { type ListOrderHold, useStillWhileHeld } from './tabs/use-list-order-hold'
import { useOpenFeedAsk } from './use-open-feed-ask'

// Enough to see what's running without pushing Computers off the first screen; Sessions has the rest.
export const FEED_WORKING_SHOWN = 3
const noToggle = () => {}

/**
 * Feed's agents: one row per thing waiting on you, each saying what (a chat's ask, an item's question,
 * someone asking to use a bot), then what's working and where. With nothing waiting, Working leads;
 * with nothing at all, one muted line says so while a computer answers and none refused to, and as of
 * when once none does.
 */
export const MobileHomeFeedAgents = memo(function MobileHomeFeedAgents(live: {
  rows: readonly AgentListRow[]
  asks: readonly FeedAsk[]
  /** What waited on computers Home gave up reaching: listed after the rest, not counted. */
  awayAsks: readonly FeedAsk[]
  /** Waiting items on bots beyond Feed's item-list fetch cap; Activity reads them on demand. */
  unfetchedAsks?: number
  /** Waiting bots beyond the fetch cap without another line in `asks`. */
  unfetchedBots?: number
  /** Unread waiting-item counts per bot key, used to count hidden items on bots shown in `asks`. */
  unfetchedItemsByBot?: ReadonlyMap<string, number>
  /** Some bot's asks are still being read, so an empty list doesn't mean nothing waits. */
  asksLoading: boolean
  hosts: readonly HostProfile[]
  handlers: AgentListRowHandlers
  /** Chats are still being read: only the placeholder shows until they land. */
  pending: boolean
  answers: HomeAnswers
  placeholder: ReactNode
  /** No section sits above it. */
  first: boolean
  now: number
  onSeeAll: () => void
  /** Feed is the tab in view. */
  active: boolean
  /** Activity lists every ask; Feed shows the newest few. */
  onSeeAllAsks: () => void
  /** Home's bots, to group each bot's asks on one line. */
  bots: readonly HomeBotRow[]
  holdOrder: ListOrderHold
}) {
  const props = useStillWhileHeld(live, live.holdOrder)
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const locale = useMobileUiLocale()
  const { asks, awayAsks } = props
  const { answering, refused, silentSince } = props.answers
  const readTime = (at: number) => formatOfflineAsOfTime(at, t, locale)
  const working = useMemo(
    () => props.rows.filter((row) => rowWorks(row, props.now)),
    [props.rows, props.now]
  )
  const hostById = new Map(props.hosts.map((host) => [host.id, host]))
  // Named only when what's working really spans computers.
  const nameDesktop = new Set(working.map((agent) => agent.hostId)).size > 1
  const shownWorking = working.slice(0, FEED_WORKING_SHOWN)
  const shownWorkspaces = shownWorking.map(agentRowWorkspaceKey)
  const sharesWorkspace = (key: string) =>
    shownWorkspaces.indexOf(key) !== shownWorkspaces.lastIndexOf(key)
  const row = (agent: AgentListRow) => (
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
      feedLead={sharesWorkspace(agentRowWorkspaceKey(agent)) ? 'chat' : 'workspace'}
    />
  )
  const [openedAsk, setOpenedAsk] = useState<string | null>(null)
  const { openAsk: show, openBotLine } = useOpenFeedAsk((chat) => {
    if (chat.offline) {
      const desktop = hostById.get(chat.hostId)?.name ?? ''
      Alert.alert(
        t('agents.list.offlineTitle', '{{desktop}} is offline', { desktop }),
        t('agents.list.offlineMessage', 'Reconnect it to open this agent.')
      )
    } else {
      props.handlers.onOpen(chat)
    }
  })
  const openAsk = (ask: FeedAsk) => {
    if (ask.kind !== 'agent' || !ask.row.offline) {
      setOpenedAsk(ask.key)
    }
    show(ask)
  }
  const besideFeed = useShownBeside()
  const askRow = (line: FeedAskRow) => {
    const hostId = feedAskHost(line)
    const silentAt = silentSince[hostId]
    const sameTitle = shownLines.filter((other) => feedAskTitle(other) === feedAskTitle(line))
    const { title, detail } = feedAskNames(line, sameTitle)
    const computer = sameTitle.some((other) => feedAskHost(other) !== hostId)
      ? (hostById.get(hostId) ?? null)
      : null
    const silent = silentAt !== undefined
    const age = silent
      ? t('components.hostOfflineBanner.asOf', 'As of {{time}}', { time: readTime(silentAt) })
      : formatTimeAgo(line.at, props.now, t)
    if (line.kind === 'agent') {
      const { row: agent } = line.ask
      const { agentType } = agent.entry.agent
      const agentHost = mobileAgentHostKey(agent.hostId, agent.entry.executionHost?.id)
      return (
        <MobileHomeFeedAskRow
          leading={
            agentType ? <MobileAgentIcon agentId={agentType} hostId={agentHost} size={16} /> : null
          }
          title={title}
          detail={detail}
          computer={computer}
          ask={feedAskText(line.ask, t)}
          more={0}
          age={age}
          lit={isAskBeside(line.ask, besideFeed)}
          dimmed={silent}
          agent={agent}
          handlers={props.handlers}
          onPress={() => openAsk(line.ask)}
        />
      )
    }
    const { bot } = line
    const botChat = line.more === 0 && line.first.kind === 'agent' ? line.first.row : undefined
    return (
      <MobileHomeFeedAskRow
        leading={
          <MobileBotAvatar
            avatar={mobileBotAvatarSource(bot.bot, bot.computerKey)}
            size={22}
            circular
          />
        }
        title={title}
        computer={computer}
        ask={feedAskText(line.first, t)}
        more={line.more}
        age={age}
        lit={isBotBeside(bot, besideFeed)}
        dimmed={silent}
        agent={botChat}
        handlers={props.handlers}
        onPress={() => {
          if (line.first.kind === 'item') {
            openAsk(line.first)
          } else {
            setOpenedAsk(line.more > 0 ? null : line.first.key)
            openBotLine(line)
          }
        }}
      />
    )
  }
  const lines = useMemo(
    () => feedAskRows([...asks, ...awayAsks], props.bots, props.unfetchedItemsByBot),
    [asks, awayAsks, props.bots, props.unfetchedItemsByBot]
  )
  const shownLines = lines.slice(0, FEED_ASKS_SHOWN)
  const totalAsks = asks.length + (props.unfetchedAsks ?? 0)
  const hiddenAsks = lines
    .slice(FEED_ASKS_SHOWN)
    .map((line) => (line.kind === 'agent' ? line.ask : line.first))
  // Activity lists no computer that is away; Threads still lists its chats.
  const moreAway = hiddenAsks.filter((ask) => awayAsks.includes(ask))
  const moreAwayChats = moreAway.filter((ask) => ask.kind === 'agent').length
  const moreAsks = hiddenAsks.length - moreAway.length + (props.unfetchedBots ?? 0)
  const showNeedsYou = shownLines.length > 0 || (totalAsks > 0 && !props.asksLoading)
  const lastAnsweredAt = Math.max(0, ...Object.values(silentSince))
  const moreWorking = working.length - FEED_WORKING_SHOWN
  const shown = useMemo(() => [lines, working], [lines, working])
  if (props.pending) {
    return <>{props.placeholder}</>
  }
  return (
    <>
      <FeedAskSteps
        asks={asks}
        active={props.active}
        ready={!props.asksLoading}
        opened={openedAsk}
        onOpen={openAsk}
      />
      {showNeedsYou ? (
        <>
          <MobileHomeSectionHeading
            prominent
            title={t('agents.sections.needsYou', 'Needs you')}
            badge={{
              count: totalAsks,
              label:
                totalAsks === 1
                  ? t('agents.sections.needYouCount_one', '{{count}} needs you', { count: 1 })
                  : t('agents.sections.needYouCount_other', '{{count}} need you', {
                      count: totalAsks
                    })
            }}
            first={props.first}
          />
          {shownLines.map((line) => (
            <RowBoundary key={line.key} of={[line]}>
              {askRow(line)}
            </RowBoundary>
          ))}
          {moreAsks > 0 ? (
            <MoreRow
              label={t('home.feed.moreWaiting', '{{count}} more waiting', { count: moreAsks })}
              onPress={props.onSeeAllAsks}
            />
          ) : null}
          {moreAwayChats > 0 ? (
            <MoreRow
              label={t('home.feed.moreInSessions', '{{count}} more in Threads', {
                count: moreAwayChats
              })}
              onPress={props.onSeeAll}
            />
          ) : null}
        </>
      ) : working.length > 0 ? null : answering.size > 0 ? (
        props.asksLoading || refused ? null : (
          <Text style={styles.calm}>{t('home.feed.nothingNeedsYou', 'Nothing needs you')}</Text>
        )
      ) : lastAnsweredAt > 0 ? (
        <Text style={styles.calm}>
          {t('home.feed.nothingWasWaiting', 'As of {{time}}, nothing was waiting', {
            time: readTime(lastAnsweredAt)
          })}
        </Text>
      ) : null}
      {working.length > 0 ? (
        <>
          <MobileHomeSectionHeading
            prominent
            title={t('agents.sections.working', 'Working')}
            first={props.first && !showNeedsYou}
          />
          {shownWorking.map((agent) => row(agent))}
          {moreWorking > 0 ? (
            <MoreRow
              label={t('home.feed.moreInSessions', '{{count}} more in Threads', {
                count: moreWorking
              })}
              onPress={props.onSeeAll}
            />
          ) : null}
        </>
      ) : null}
      <ListMoves inline data={shown} />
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
  // On the rows' text edge, as quiet as a footnote: an empty Feed shouldn't shout that it's empty.
  calm: {
    ...type.rowSubtitle,
    color: colors.textMuted,
    paddingTop: spacing.lg,
    paddingLeft: spacing.lg + LIST_LEADING_SLOT + spacing.md,
    paddingRight: spacing.lg
  },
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
