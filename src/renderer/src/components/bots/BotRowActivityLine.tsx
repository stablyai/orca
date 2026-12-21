import React, { useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { botTarget } from '@/lib/bot-hosts'
import { buildWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/worktree-agent-rows'
import { selectLiveAgentStatusEntriesForWorktree } from '@/components/sidebar/workspace-card/activity/worktree-agent-row-selectors'
import { useNow } from '@/lib/window-activity/use-now'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import type { BotHostDown } from '@/lib/bot-host-views'
import {
  useBotPairedServerAsk,
  useBotWaits,
  useListedBotItemsNeedingOwner
} from '@/lib/bot-catalog'
import { usePublishedBotNeedsYou } from './bot-needs-you-published'
import { useStructuredAgentSessionsStarting } from '@/components/native-chat/session/status/structured-agent-session-status-hooks'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { Bot } from '../../../../shared/bot-types'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { formatWaitTime } from './bot-wait-copy'
import { CONNECTOR_SOURCE_ICONS } from '../native-chat/NativeChatConnectorAskerTag'
import { selectBotRowLine, type BotRowLine, type BotRowPlace } from './bot-row-activity-line'
import { foldBotStatus, type BotRowStatus } from '../../../../shared/bots/bot-row-status'
import { botRowLineText, botRowReplyingAt } from '../../../../shared/bots/bot-row-line'
import { countLiveBotWorkspaces } from '../../../../shared/bots/bot-sidebar-workspaces'
import { useBotStatusWorkerWorkspaces, useLiveWorkspaceStatuses } from './use-bot-worker-statuses'
import { useBotOthersWorkScope, useBotOwnChats } from '@/lib/bot-own-work'
import {
  isWorkspaceOwnedByThisWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useBotHomeFeedAgentStatusEntries } from './bot-feed-home-status'
import { useBotHomeStatus } from './use-bot-home-status'
import {
  botRowLimit,
  usageLimitStopText,
  type BotRowLimit
} from '../../../../shared/bots/bot-usage-limit-stop'
import { useBotUsageLimitStops } from './use-bot-usage-limit-stops'

const NO_LINKS: NonNullable<FolderWorkspace['externalConversations']> = []
const NO_ENTRIES: AgentStatusEntry[] = []

function hasActiveAntigravityChild(entry: AgentStatusEntry): boolean {
  if (entry.agentType !== 'antigravity') {
    return false
  }
  if (
    entry.children?.some(
      (child) =>
        child.membership === 'live' &&
        (child.state === 'working' || child.state === 'blocked' || child.state === 'waiting')
    )
  ) {
    return true
  }
  return (
    entry.subagents?.some(
      (sub) => sub.state === 'working' || sub.state === 'blocked' || sub.state === 'waiting'
    ) ?? false
  )
}

function hasWaitingAntigravityChild(entry: AgentStatusEntry): boolean {
  if (entry.agentType !== 'antigravity') {
    return false
  }
  if (
    entry.children?.some(
      (child) =>
        child.membership === 'live' && (child.state === 'blocked' || child.state === 'waiting')
    )
  ) {
    return true
  }
  return entry.subagents?.some((sub) => sub.state === 'blocked' || sub.state === 'waiting') ?? false
}

/** What the bot row's second line says, if anything. `needsYou`, where the caller reads the bot's
 *  Needs you count, is the count the line falls back to. */
export function useBotRowLine(
  bot: Bot,
  home: FolderWorkspace,
  needsYou?: number,
  options?: { readonly skipHostReads?: boolean }
): {
  line: BotRowLine | null
  limit: BotRowLimit | null
  now: number
  needsYou: boolean
  status: BotRowStatus
} {
  const skipHostReads = options?.skipHostReads === true
  const t = useTranslate()
  const links = home.externalConversations ?? NO_LINKS
  const chats = useBotOwnChats(bot.paused || skipHostReads ? null : bot)
  const paneKeys = useMemo(
    () =>
      bot.paused
        ? []
        : [
            ...(bot.chatSessionId ? [chatPaneKey(bot.chatSessionId)] : []),
            ...links.map((link) => link.paneKey),
            ...(chats ?? []).map((chat) => chat.paneKey)
          ],
    [bot.paused, bot.chatSessionId, links, chats]
  )
  // Its chats' and threads' own status rows: a settled chat has no tab, so the home's row list drops it.
  const ownEntries = useAppStoreFields(
    ['agentStatusByPaneKey'],
    useShallow((state) =>
      paneKeys.flatMap((paneKey) => {
        const entry = state.agentStatusByPaneKey.get(paneKey)
        return entry ? [entry] : []
      })
    )
  )
  const homeWorkspaceId = folderWorkspaceKey(home.id)
  const ownershipSnapshot = useWindowOwnershipSnapshot()
  const ownedHere = isWorkspaceOwnedByThisWindow(homeWorkspaceId, bot.hostId, ownershipSnapshot)
  // The rest of its home's open sessions (runs, Look around), which count only as needing you or working.
  const homeEntries = useAppStore((state) =>
    bot.paused ? NO_ENTRIES : selectLiveAgentStatusEntriesForWorktree(state, homeWorkspaceId)
  )
  // When another window owns the home, stand-ins are fenced there; read live chat rows from the feed.
  const feedEntries = useBotHomeFeedAgentStatusEntries(
    bot,
    homeWorkspaceId,
    !bot.paused && !ownedHere
  )
  // Other people's chats and workers in the Home are theirs, not this reader's work.
  const others = useBotOthersWorkScope(skipHostReads ? null : bot)
  const entries = useMemo(() => {
    const seen = new Set(ownEntries.map((entry) => entry.paneKey))
    const merged: AgentStatusEntry[] = [...ownEntries]
    for (const entry of homeEntries) {
      if (!seen.has(entry.paneKey) && !others.hasPane(entry.paneKey)) {
        seen.add(entry.paneKey)
        merged.push(entry)
      }
    }
    for (const entry of feedEntries) {
      if (!seen.has(entry.paneKey) && !others.hasPane(entry.paneKey)) {
        seen.add(entry.paneKey)
        merged.push(entry)
      }
    }
    return merged
  }, [ownEntries, homeEntries, feedEntries, others])
  const sessionIds = useMemo(
    () =>
      bot.paused
        ? []
        : [...(bot.chatSessionId ? [bot.chatSessionId] : []), ...links.map((l) => l.sessionId)],
    [bot.paused, bot.chatSessionId, links]
  )
  const startingSessionIds = useStructuredAgentSessionsStarting(sessionIds, botTarget(bot))
  const waits = useBotWaits(bot)
  const pairedServerAsk = useBotPairedServerAsk(bot)
  const statusWorkers = useBotStatusWorkerWorkspaces(skipHostReads ? null : bot, home)
  const workerIds = useMemo(
    () => (bot.paused ? [] : statusWorkers.map((worktree) => worktree.id)),
    [bot.paused, statusWorkers]
  )
  const workerStatuses = useLiveWorkspaceStatuses(workerIds)
  const stopWorkspaces = useMemo(
    () => (bot.paused ? [] : [folderWorkspaceKey(home.id), ...workerIds]),
    [bot.paused, home.id, workerIds]
  )
  const [stop] = useBotUsageLimitStops(bot, stopWorkspaces)
  const workers = useMemo(() => countLiveBotWorkspaces(workerStatuses.values()), [workerStatuses])
  const now = useNow(60_000)
  const rows = useMemo(() => buildWorktreeAgentRows({ tabs: [], entries, now }), [entries, now])
  // Its home's own status also reads terminal pane titles, which `rows` (built without tabs) misses.
  const homeStatus = useBotHomeStatus(bot, homeWorkspaceId, { skipHostReads })
  // The panel, tab badge or toggle's count when one is mounted for the bot; else the rows' own asks
  // plus the items its host's list counted. Neither starts a read.
  const published = usePublishedBotNeedsYou(bot)
  const listedItems = useListedBotItemsNeedingOwner(bot)
  // Any of its own rows or workers working or waiting: the line is theirs, not the stop's.
  const busy = useMemo(
    () =>
      homeStatus === 'working' ||
      homeStatus === 'permission' ||
      workers.working > 0 ||
      workers.permission > 0 ||
      entries.some(hasActiveAntigravityChild) ||
      rows.some(
        (row) =>
          row.rowSource !== 'subagent' &&
          (row.state === 'working' || row.state === 'blocked' || row.state === 'waiting')
      ),
    [entries, homeStatus, rows, workers]
  )
  const hasNeedsYou = useMemo(
    () =>
      !bot.paused &&
      (pairedServerAsk ||
        workers.permission > 0 ||
        entries.some(hasWaitingAntigravityChild) ||
        rows.some(
          (row) =>
            row.rowSource !== 'subagent' && (row.state === 'blocked' || row.state === 'waiting')
        )),
    [bot.paused, entries, pairedServerAsk, rows, workers.permission]
  )
  const line = selectBotRowLine(
    {
      paused: bot.paused,
      pairedServerAsk,
      startingSessionIds,
      rows,
      chatSessionId: bot.chatSessionId,
      chatStartedAt: bot.chatStartedAt,
      links,
      chats,
      waits,
      workers,
      needsYou: needsYou ?? published ?? undefined,
      itemsNeedingYou: listedItems ?? undefined,
      now
    },
    t
  )
  const limit = botRowLimit(stop, line, busy, bot.chatSessionId, t)
  // A paired server's prompt waits in its Home chat: the row's dot says it needs the owner.
  const status =
    pairedServerAsk && !bot.paused ? 'permission' : foldBotStatus(homeStatus, bot.paused)
  return { line, limit, now, needsYou: hasNeedsYou, status }
}

/** How long ago the line's activity was, shown on the row's first line. */
export function botRowLineAge(
  line: BotRowLine | null,
  now: number,
  intlLocale: string
): string | null {
  return line?.kind === 'activity' && line.at !== null
    ? formatUiShortTimeAgo(line.at, intlLocale, now)
    : null
}

/** The second line: its text truncates first, the trailing control stays. */
export function BotRowLineView({
  line,
  fallback = null,
  unread,
  now,
  down = null,
  leading = null,
  trailing = null
}: {
  line: BotRowLine | null
  /** Shown when there is no line: the bot's purpose, so the row has no blank line. */
  fallback?: string | null
  unread: boolean
  now: number
  /** Its server can't be reached (away, or still connecting), so the line says so in place of its
   *  last activity. */
  down?: BotHostDown
  /** Before the text: a paired server's host pill, as a remote workspace's second line has. */
  leading?: React.ReactNode
  trailing?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-xs leading-4 text-muted-foreground">
      {leading}
      {/* No title: the row's hover card shows the whole line. */}
      <span className={cn('min-w-0 flex-1 truncate', unread && 'text-foreground')}>
        <BotRowLineText line={line} fallback={fallback} now={now} down={down} />
      </span>
      {trailing}
    </div>
  )
}

/** The line's words, with a place's label and icon, for a container that truncates them. */
export function BotRowLineText({
  line,
  limit = null,
  fallback = null,
  now,
  down = null
}: {
  line: BotRowLine | null
  limit?: BotRowLimit | null
  /** Shown when there is no line: the bot's purpose. */
  fallback?: string | null
  now: number
  down?: BotHostDown
}): React.JSX.Element {
  const t = useTranslate()
  if (down) {
    return <>{botHostDownText(t, down)}</>
  }
  if (limit) {
    return (
      <>
        {limit.place ? (
          <>
            <span className="font-medium text-foreground">{limit.place}</span>
            {' · '}
          </>
        ) : null}
        {usageLimitStopText(t, limit.stop)}
      </>
    )
  }
  if (line?.kind === 'activity' && line.place) {
    return (
      <>
        <BotRowPlaceLabel place={line.place} />
        {' · '}
        {line.text}
      </>
    )
  }
  if (line?.kind === 'replying' && line.place) {
    return <ReplyingAtLabel place={line.place} />
  }
  return <>{line ? lineText(t, line, now) : (fallback ?? '')}</>
}

/** The hover card's copy of the row's line, whole and with markdown stripped. */
export function BotHoverLatestLine({
  line,
  now,
  belowShareLine = false
}: {
  line: BotRowLine | null
  now: number
  /** The share line above already draws the divider. */
  belowShareLine?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  if (!line || line.kind === 'paused') {
    return null
  }
  const age =
    line.kind === 'activity' && line.at !== null
      ? formatUiRelativeTime(line.at - now, intlLocale)
      : null
  const text = lineText(t, line, now)
  return (
    <div
      className={cn(
        'line-clamp-3 text-xs leading-snug text-foreground',
        belowShareLine ? 'mt-2' : 'mt-2.5 border-t border-border pt-2'
      )}
    >
      {age ? <span className="text-muted-foreground">{age} · </span> : null}
      {text}
    </div>
  )
}

function BotRowPlaceLabel({ place }: { place: BotRowPlace }): React.JSX.Element {
  const SourceIcon = place.source ? CONNECTOR_SOURCE_ICONS[place.source] : undefined
  return (
    <span className="font-medium text-foreground">
      {SourceIcon ? <SourceIcon className="mr-1 inline-block size-3 align-[-2px]" /> : null}
      {place.label}
    </span>
  )
}

const PLACE_SLOT = '\u0000'

function ReplyingAtLabel({ place }: { place: BotRowPlace }): React.JSX.Element {
  const t = useTranslate()
  const [before = '', after = ''] = botRowReplyingAt(t, place, PLACE_SLOT).split(PLACE_SLOT)
  return (
    <>
      {before}
      <BotRowPlaceLabel place={place} />
      {after}
    </>
  )
}

// Takes the render's t, not module translate(): React Compiler memoizes this call on its arguments,
// so a module translate() here kept the previous language after a switch.
function lineText(t: Translate, line: BotRowLine, now: number): string {
  return botRowLineText(line, t, (by) => formatWaitTime(by, now))
}

/** What a bot's line says while its server can't be reached. */
export function botHostDownText(t: Translate, down: Exclude<BotHostDown, null>): string {
  return down === 'connecting'
    ? t('bots.row.connecting', 'Connecting…')
    : t('bots.row.disconnected', 'Disconnected')
}
