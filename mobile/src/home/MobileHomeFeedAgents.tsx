import { ChevronRight } from 'lucide-react-native'
import { memo, useMemo, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { agentRowWorkspaceKey } from '../agents/agent-list-model'
import { rowWorks, type AgentListRow } from '../agents/agent-list-rows'
import { MobileAgentListRow, type AgentListRowHandlers } from '../agents/MobileAgentListRows'
import { LIST_LEADING_SLOT } from '../components/list/ListRow'
import { MobileSegmentedControl } from '../components/controls/MobileSegmentedControl'
import { createStoredPreference } from '../storage/create-stored-preference'
import type { HostProfile } from '../host-catalog/host-profile'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { formatTimeAgo } from '../worktree/agent-lineage/agent-row-display'
import { MobileHomeFeedAskRow } from './MobileHomeFeedAskRow'
import { feedAskRows, feedAskText, type FeedAskRow } from './feed-ask-rows'
import type { HomeBotRow } from './bots/home-bot-row-views'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { MobileBotAvatar } from '../bots/avatars/MobileBotAvatar'
import { mobileBotAvatarSource } from '../bots/host-bot-row-facts'
import { MobileHomeSectionHeading } from './MobileHomeSectionHeading'
import { FEED_ASKS_SHOWN, type FeedAsk } from './use-feed-asks'
import { type ListOrderHold, useHeldListOrder } from './tabs/use-list-order-hold'
import { useOpenFeedAsk } from './use-open-feed-ask'

// Enough to see what's running without pushing Computers off the first screen; Sessions has the rest.
export const FEED_WORKING_SHOWN = 3
const noToggle = () => {}
const agentRowKey = (row: AgentListRow) => row.key
const feedAskRowKey = (line: FeedAskRow) => line.key

type WorkingView = 'chats' | 'workers' | 'all'
const workingView = createStoredPreference<WorkingView>({
  key: 'orca:homeFeedWorkingView',
  initial: 'chats',
  decode: (raw) => (raw === 'workers' || raw === 'all' ? raw : 'chats'),
  encode: (value) => value,
  saveFailedMessage: 'Could not save the Home feed filter.'
})

// A new row must appear at its live rank even if the preceding row is below the cutoff.
function mergeFeedOrder(previous: string[], live: readonly string[]): string[] {
  const current = new Set(live)
  const known = new Set(previous)
  if (known.size !== previous.length || current.size !== live.length) {
    return [...live]
  }
  const kept = previous.filter((key) => current.has(key))
  let index = 0
  return live.map((key) => (known.has(key) ? kept[index++]! : key))
}

/**
 * Feed's agents: one row per thing waiting on you, each saying what (a chat's ask, an item's question,
 * someone asking to use a bot), then what's working and where. With nothing waiting, Working leads;
 * with nothing at all, one muted line says so, once a computer has answered.
 */
export const MobileHomeFeedAgents = memo(function MobileHomeFeedAgents(props: {
  rows: readonly AgentListRow[]
  asks: readonly FeedAsk[]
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
  /** A computer in reach has listed its agents. Without one, an empty Feed can't say nothing waits. */
  known: boolean
  placeholder: ReactNode
  /** No section sits above it. */
  first: boolean
  now: number
  onSeeAll: () => void
  /** Activity lists every ask; Feed shows the newest few. */
  onSeeAllAsks: () => void
  /** Home's bots, to group each bot's asks on one line. */
  bots: readonly HomeBotRow[]
  holdOrder: ListOrderHold
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { asks, holdOrder } = props
  const working = useMemo(
    () => props.rows.filter((row) => rowWorks(row, props.now)),
    [props.rows, props.now]
  )
  const heldWorking = useHeldListOrder(working, agentRowKey, holdOrder, { merge: mergeFeedOrder })
  const view = workingView.useValue()
  const workers = heldWorking.filter((agent) => agent.delegatedByBot)
  const chats = heldWorking.length - workers.length
  const mixed = workers.length > 0 && chats > 0
  // A saved filter must never leave an empty preview when only the other kind is running.
  const visible =
    !mixed || view === 'all'
      ? heldWorking
      : view === 'workers'
        ? workers
        : heldWorking.filter((agent) => !agent.delegatedByBot)
  const hostById = new Map(props.hosts.map((host) => [host.id, host]))
  // Named only when what's working really spans computers.
  const nameDesktop = new Set(heldWorking.map((agent) => agent.hostId)).size > 1
  const shownWorking = visible.slice(0, FEED_WORKING_SHOWN)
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
  const { openAsk, openBotLine } = useOpenFeedAsk(props.handlers.onOpen)
  const askRow = (line: FeedAskRow) => {
    const age = formatTimeAgo(line.at, props.now, t)
    if (line.kind === 'agent') {
      // A plain chat is known by its workspace.
      const { row: agent } = line.ask
      const { agentType } = agent.entry.agent
      return (
        <MobileHomeFeedAskRow
          key={line.key}
          leading={agentType ? <MobileAgentIcon agentId={agentType} size={16} /> : null}
          title={agent.entry.workspaceName}
          ask={feedAskText(line.ask, t)}
          more={0}
          age={age}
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
        key={line.key}
        leading={
          <MobileBotAvatar
            avatar={mobileBotAvatarSource(bot.bot, bot.computerKey)}
            size={22}
            circular
          />
        }
        title={bot.title}
        ask={feedAskText(line.first, t)}
        more={line.more}
        age={age}
        agent={botChat}
        handlers={props.handlers}
        onPress={() => (line.first.kind === 'item' ? openAsk(line.first) : openBotLine(line))}
      />
    )
  }
  const lines = useMemo(
    () => feedAskRows(asks, props.bots, props.unfetchedItemsByBot),
    [asks, props.bots, props.unfetchedItemsByBot]
  )
  const heldLines = useHeldListOrder(lines, feedAskRowKey, holdOrder, { merge: mergeFeedOrder })
  const shownLines = heldLines.slice(0, FEED_ASKS_SHOWN)
  const totalAsks = asks.length + (props.unfetchedAsks ?? 0)
  const moreAsks = heldLines.length - shownLines.length + (props.unfetchedBots ?? 0)
  const showNeedsYou = shownLines.length > 0 || (totalAsks > 0 && !props.asksLoading)
  const moreWorking = visible.length - shownWorking.length
  if (props.pending) {
    return <>{props.placeholder}</>
  }
  return (
    <>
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
          {shownLines.map(askRow)}
          {moreAsks > 0 ? (
            <MoreRow
              label={t('home.feed.moreWaiting', '{{count}} more waiting', { count: moreAsks })}
              onPress={props.onSeeAllAsks}
            />
          ) : null}
        </>
      ) : props.known && working.length === 0 && !props.asksLoading ? (
        <Text style={styles.calm}>{t('home.feed.nothingNeedsYou', 'Nothing needs you')}</Text>
      ) : null}
      {working.length > 0 ? (
        <>
          <MobileHomeSectionHeading
            prominent
            title={t('agents.sections.working', 'Working')}
            first={props.first && !showNeedsYou}
          />
          {mixed ? (
            <View style={styles.filters}>
              <MobileSegmentedControl<WorkingView>
                segments={[
                  { value: 'chats', label: `${t('bots.panel.chats', 'Chats')} ${chats}` },
                  {
                    value: 'workers',
                    label: `${t('agents.filterSheet.workers', 'Workers')} ${workers.length}`
                  },
                  {
                    value: 'all',
                    label: `${t('agentHistory.panel.all', 'All')} ${heldWorking.length}`
                  }
                ]}
                selected={view}
                onSelect={workingView.setValue}
                scrollWhenCrowded
                largeTargets
              />
            </View>
          ) : null}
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
  filters: { marginHorizontal: spacing.lg, marginBottom: spacing.sm },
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
