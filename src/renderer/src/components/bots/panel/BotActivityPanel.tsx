import React, { useMemo, useState } from 'react'
import { Collapse, CollapsePresence } from '@/components/ui/collapse'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { botRefKey } from '@/lib/bot-hosts'
import { useHostBots } from '@/lib/bot-catalog'
import { useBotHostDown } from '@/lib/bot-host-views'
import { useNow } from '@/lib/window-activity/use-now'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import { isProjectOwnedBot } from '#shared/bots/workspaces/project-bot'
import type { BotItem } from '#shared/bots/items/bot-items'
import type { Worktree } from '#shared/worktree/types'
import { HiddenWorkerPromoteBanner } from '../workspaces/HiddenWorkerPromoteBanner'
import { ChatWorkersActivity, ChatWorkersActivitySections } from '../work/ChatWorkersActivity'
import { BotUpNextSection } from '../automations/BotUpNextSection'
import { NO_ACTIVITY, useBotActivityAuthorityRead } from '../work/use-bot-activity'
import { useBotAutomationDelete } from '../automations/use-bot-automation-delete'
import {
  hiddenAutomationCardKeys,
  withoutHiddenAutomations
} from '../automations/bot-automation-delete-hides'
import { useBotNeedsYouCount, useBotNow } from '../needs-you/use-bot-now'
import { updateBotReporting } from '../settings-view/bot-update-reporting'
import { useBotPictureSetting } from '../../settings/bots/use-bot-picture-setting'
import { BotPanelHeader } from './BotPanelHeader'
import { BotProjectContextChip } from '../workspaces/BotProjectContextChip'
import {
  BOT_PANEL_STICKY_HEADER_CLEARANCE,
  BOT_PANEL_STICKY_HEADER_SEARCH_CLEARANCE,
  BotPanelStickyHeader
} from './BotPanelStickyHeader'
import {
  botAutomationCardRows,
  botNextRun,
  botRunningRow,
  type BotAutomationCardRow
} from '../automations/bot-automation-card'
import type { BotNeedsYouAsks } from '../needs-you/BotNeedsYouSection'
import { BotUpcomingSection } from '../automations/BotUpcomingSection'
import { useBotForWorkspace, useBotGroupForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { useRightSidebarProjectBotContext } from '@/components/right-sidebar/activity-bar/use-right-sidebar-project-bot'
import { BotGroupItemsPanel } from '../groups/BotGroupItemsPanel'
import { useGroupItemOwnerCheck, type GroupItemOwner } from '../groups/bot-group-items-scope'
import {
  botSettingsKey,
  setBotSettingsPlace,
  useBotSettingsPlace
} from '@/lib/bots/settings/bot-settings-place'
import { BotSettingsView } from '../settings-view/BotSettingsView'
import {
  BOT_ITEM_GROUP_IDS,
  botItemsByDispatch,
  type BotItemFilter
} from '../../../../../shared/bots/bot-item-groups'
import {
  BotItemsFilterButton,
  BotItemsFilterChips,
  type BotItemsPeople
} from '../items/list/BotItemsFilter'
import {
  BotItemsSearchBar,
  BotItemsSearchButton,
  useBotItemsSearch
} from '../items/list/BotItemsSearch'
import {
  botItemPersonMark,
  botPersonPick,
  botItemsWhoseOfPick,
  botPickedOther
} from '../../../../../shared/bots/chats/bot-chat-people'
import { useBotPeoplePick } from '../access/BotPersonPickItems'
import { BotItemsSection } from '../items/list/BotItemsSection'
import { BotItemsReadFailed } from '../items/list/BotItemsReadFailed'
import { beginItemChatFollow, useItemChatFollow } from '../items/opening/bot-item-beside-chat-open'
import { BotItemOwnerCheck, checkMovedItemOwner } from '../items/bot-item-owner-check'
import { BotItemPane } from '../items/BotItemPane'
import { hasPendingBotItemOpenRequest, useBotItemOpenRequest } from '../items/opening/bot-item-open'
import { botItemWalkReturnRow } from '../../../../../shared/bots/items/bot-item-walk'
import { useBotItems } from '../items/list/use-bot-items'
import { useBotItemsFilter, useBotPersonFilter } from '../items/list/use-bot-items-filter'
import { useBotItemsHeldView } from '../items/list/use-bot-items-held-view'
import { useBotItemsSeenMark, useMarkBotItemsOpened } from '../items/list/use-bot-items-seen-mark'
import {
  loadedBotItemWalkList,
  useBotItemWalk,
  type BotItemWalkList
} from '../items/use-bot-item-walk'
import { useColdRestoreReconnect } from '../items/bot-item-cold-restore'
import { useBotItemBackFocus } from '../items/use-bot-item-back-focus'
import {
  botItemsShownReadState,
  useBotItemsShownGroups,
  useBotItemsShownRead
} from '../items/list/use-bot-items-shown-list'
import { useRightSidebarGutterResize } from '@/components/right-sidebar/layout/right-sidebar-gutter-resize'

/** Focus after the panel shows Activity again: the gear that opened settings. */
function focusGearAfterClose(panel: HTMLElement | null): void {
  requestAnimationFrame(() => panel?.querySelector<HTMLElement>('[data-bot-panel-gear]')?.focus())
}

/** The right sidebar's Activity panel: a bot's header and Activity list or its settings, a group's
 *  members' items, or the focused chat's workers. */
export default function BotActivityPanel(): React.JSX.Element | null {
  const workspaceId = useAppStoreKey('activeWorktreeId')
  const hostId = useAppStoreKey('activeWorkspaceExecutionHostId') ?? undefined
  const bot = useBotForWorkspace(workspaceId, hostId)
  const group = useBotGroupForWorkspace(bot ? null : workspaceId)
  const projectBotContext = useRightSidebarProjectBotContext(!bot && !group)
  if (group) {
    return <BotGroupItemsPanel key={botRefKey(group)} group={group} />
  }
  const effectiveBot = bot ?? projectBotContext?.bot ?? null
  if (!effectiveBot) {
    return <ChatWorkersActivity />
  }
  const showFocusedChatWorkers =
    isProjectOwnedBot(effectiveBot) || (!bot && projectBotContext?.mode === 'project-worktree')
  const activeProjectWorktree =
    !bot && projectBotContext?.mode === 'project-worktree' ? projectBotContext.targetWorktree : null
  return (
    <BotActivityForBot
      key={botRefKey(effectiveBot)}
      bot={effectiveBot}
      showFocusedChatWorkers={showFocusedChatWorkers}
      activeProjectWorktree={activeProjectWorktree}
    />
  )
}

/** A shared agent shows a teammate their own Activity, read-only: its settings stay its owner's. */
function BotActivityForBot({
  bot,
  showFocusedChatWorkers = false,
  activeProjectWorktree = null
}: {
  bot: Bot
  showFocusedChatWorkers?: boolean
  activeProjectWorktree?: Worktree | null
}): React.JSX.Element {
  const readOnly = useSharedBotHostOf(bot.hostId) !== null
  return readOnly ? (
    <div className="flex min-h-0 flex-1 flex-col">
      <BotActivityTab
        bot={bot}
        readOnly
        showFocusedChatWorkers={showFocusedChatWorkers}
        activeProjectWorktree={activeProjectWorktree}
      />
    </div>
  ) : (
    <BotActivityOrSettings
      bot={bot}
      showFocusedChatWorkers={showFocusedChatWorkers}
      activeProjectWorktree={activeProjectWorktree}
    />
  )
}

function BotActivityOrSettings({
  bot,
  showFocusedChatWorkers = false,
  activeProjectWorktree = null
}: {
  bot: Bot
  showFocusedChatWorkers?: boolean
  activeProjectWorktree?: Worktree | null
}): React.JSX.Element {
  const settings = useBotSettingsPlace('panel', bot)
  const panel = React.useRef<HTMLDivElement | null>(null)
  if (!settings) {
    return (
      <div ref={panel} className="flex min-h-0 flex-1 flex-col">
        <BotActivityTab
          bot={bot}
          showFocusedChatWorkers={showFocusedChatWorkers}
          activeProjectWorktree={activeProjectWorktree}
        />
      </div>
    )
  }
  const close = (): void => {
    const hadFocus = panel.current?.contains(document.activeElement) ?? false
    setBotSettingsPlace('panel', null)
    if (hadFocus) {
      focusGearAfterClose(panel.current)
    }
  }
  return (
    <div ref={panel} className="flex min-h-0 flex-1 flex-col">
      <BotSettingsView
        bot={bot}
        host="panel"
        onExit={close}
        onDeleted={() => setBotSettingsPlace('panel', null)}
      />
    </div>
  )
}

function BotActivityTab({
  bot,
  readOnly = false,
  showFocusedChatWorkers = false,
  activeProjectWorktree = null
}: {
  bot: Bot
  readOnly?: boolean
  showFocusedChatWorkers?: boolean
  activeProjectWorktree?: Worktree | null
}): React.JSX.Element {
  const t = useTranslate()
  const activityRead = useBotActivityAuthorityRead(bot)
  // Its server is down: the panel shows the last read with its actions off until it's back.
  const hostDown = useBotHostDown(bot.hostId)
  const offline = hostDown !== null
  const deletion = useBotAutomationDelete(bot, activityRead, offline)
  const listedActivity = activityRead.read?.activity ?? NO_ACTIVITY
  // One projection for every place this tab names an automation: deleted here, it's gone from all.
  const activity = useMemo(
    () => withoutHiddenAutomations(listedActivity, deletion.hidden),
    [listedActivity, deletion.hidden]
  )
  const hiddenCardKeys = useMemo(
    () => hiddenAutomationCardKeys(listedActivity, deletion.hidden),
    [listedActivity, deletion.hidden]
  )
  const now = useBotNow(bot)
  const [filter, setFilterState] = useBotItemsFilter(botRefKey(bot))
  // The row Back returns focus to; another filter shows other rows.
  const [returnTo, setReturnTo] = useState<string | null>(null)
  const setFilter = (next: BotItemFilter): void => {
    setReturnTo(null)
    setFilterState(next)
  }
  // Whose items, per screen: a shared bot opens on the viewer's own, the owner's or a teammate's.
  const entries = useBotPeoplePick(bot)
  const [picked, setPicked] = useBotPersonFilter(botRefKey(bot))
  const pick = botPersonPick(entries, picked)
  const personPick: BotItemsPeople | null = entries
    ? {
        entries,
        pick,
        onPick: (next) => {
          setReturnTo(null)
          hold()
          setPicked(next)
        }
      }
    : null
  const picture = useBotPictureSetting(bot, (updates) => updateBotReporting(bot, updates))
  // "Today at…" and "next" roll over with the clock; a minute is fine-grained enough.
  const clock = useNow(60_000)
  // Read above the list/item switch: an open item walks this list, and Back finds its row in it. One
  // source for the list: its own read (the person's or chats' when scoped) gives its rows, seen mark,
  // failures and filter controls.
  const whose = botItemsWhoseOfPick(pick, bot)
  const items = useBotItems(bot, undefined, true, filter.chatIds === null && whose === 'default')
  const read = items.read
  const latest = useBotItemsShownRead(bot, read, filter, whose)
  // A person's first read keeps the last person's list up, named as theirs, until it lands.
  const {
    view: { shown, shownPick },
    isHeld,
    hold
  } = useBotItemsHeldView(
    { shown: latest, shownPick: pick },
    botItemsShownReadState(latest, items).state === 'loading'
  )
  const shownRead = botItemsShownReadState(shown, items)
  const seenAtOpen = useBotItemsSeenMark(bot, shown.read, shownRead.landed)
  const list = useBotItemsShownGroups(bot, shown, filter, clock, seenAtOpen ?? '')
  const scroll = React.useRef<HTMLDivElement | null>(null)
  const canSearch = Boolean(list.read && list.items.length > 0)
  const search = useBotItemsSearch({
    groups: list.groups,
    panelRef: scroll,
    enabled: canSearch,
    onOpen: offline ? undefined : (item) => openListed(item)
  })
  // Held, a person's own read is closed; the bot's stays open.
  const walkList: BotItemWalkList =
    search.result || (isHeld && list.scoped)
      ? loadedBotItemWalkList((search.result ?? list).groups)
      : isHeld
        ? { ...list, held: true }
        : list
  const ownerFallback = t('bots.items.filter.owner', 'Owner')
  const personMark = useMemo(
    () =>
      entries && shownPick.kind === 'everyone'
        ? (item: BotItem) => botItemPersonMark(item, bot.shareViewer, ownerFallback)
        : null,
    [entries, shownPick.kind, bot.shareViewer, ownerFallback]
  )
  const walk = useBotItemWalk(walkList, botRefKey(bot), {
    skipColdRestore: hasPendingBotItemOpenRequest(bot)
  })
  const openUid = walk.uid
  // Given to another bot while it's open, the item stays up as that bot's. A teammate reads only this one.
  const [movedTo, setMovedTo] = useState<GroupItemOwner | null>(null)
  const newOwnerId = movedTo?.uid === openUid ? movedTo?.botId : undefined
  const hostBots = useHostBots(bot.hostId, newOwnerId !== undefined)
  const itemBot = hostBots.find((each) => each.id === newOwnerId) ?? bot
  const checkItemOwner = useGroupItemOwnerCheck(
    readOnly ? null : openUid,
    itemBot,
    false,
    setMovedTo,
    checkMovedItemOwner
  )
  const listedOpenItem = openUid
    ? (list.items.find((item) => item.uid === openUid) ??
      read?.items.find((item) => item.uid === openUid))
    : undefined
  const coldOffline = Boolean(
    walk.coldPhase === 'cold_pending' &&
    !listedOpenItem &&
    (hostDown === 'offline' || hostDown === 'full')
  )
  useColdRestoreReconnect(bot.hostId, walk, coldOffline)
  useMarkBotItemsOpened(
    bot,
    read,
    items.landed,
    walk.uid === null && !hasPendingBotItemOpenRequest(bot)
  )
  const openItem = useItemChatFollow(openUid, (uid) => {
    setReturnTo(null)
    walk.open(uid)
  })
  const openListed = (item: BotItem): void => {
    const needs = list.groups.needs_you.some((each) => each.uid === item.uid)
    openItem(item.uid, needs ? beginItemChatFollow(bot, item.uid) : undefined)
  }
  const showList = (): void => {
    setReturnTo(null)
    walk.close()
  }
  useBotItemOpenRequest(bot, (uid, _owner, follow) => openItem(uid, follow), showList)
  const back = (): void => {
    const left = walk.close()
    const listed = BOT_ITEM_GROUP_IDS.flatMap((id) => walkList.groups[id].map((item) => item.uid))
    setReturnTo(left ? botItemWalkReturnRow(left.walk, left.uid, listed) : null)
  }
  const gutterResize = useRightSidebarGutterResize(scroll)
  useBotItemBackFocus(walk.uid !== null, scroll)
  const automationRows = useMemo(
    () => botAutomationCardRows(bot, activity, clock),
    [bot, activity, clock]
  )
  const stoppedForSignIn = useMemo(
    () =>
      now.stoppedForSignIn.flatMap((row) =>
        deletion.hidden.has(row.automation.id) ? [] : [{ ...row, hostId: bot.hostId }]
      ),
    [now.stoppedForSignIn, bot.hostId, deletion.hidden]
  )
  // Every ask leads Needs you, whatever the filter: Needs you only keeps them all.
  const asks = useMemo<BotNeedsYouAsks>(() => {
    const byDispatch = botItemsByDispatch(read?.items ?? [])
    return {
      needs: now.needs,
      stoppedForSignIn,
      itemOf: (dispatchId: string) => byDispatch.get(dispatchId) ?? null
    }
  }, [read, now.needs, stoppedForSignIn])
  // The badge's count, unfiltered: the header's dot and line say what the Items tab says.
  const needsYou = useBotNeedsYouCount(bot, now)
  const hasConnectorNeed = now.needs.some((need) => need.kind === 'connector')
  const rowName = (row: BotAutomationCardRow): string =>
    row.kind === 'look-around'
      ? t('settings.bots.lookAround.title', 'Look around')
      : row.kind === 'automation' || row.kind === 'wait'
        ? row.row.automation.name
        : t('bots.upcoming.tidyUp', 'Tidy memory')
  const runningRow = botRunningRow(automationRows)
  const nextRow = botNextRun(automationRows)
  const quiet = {
    running: runningRow ? rowName(runningRow) : null,
    next: nextRow ? { name: rowName(nextRow), at: nextRow.nextAt ?? 0 } : null
  }
  const teammate = botPickedOther(shownPick, entries)?.label ?? null
  const hasFilterChips = Boolean(list.read && (filter.needsYou || teammate))
  if (openUid && !coldOffline) {
    return (
      <BotItemOwnerCheck value={checkItemOwner}>
        <BotItemPane
          bot={itemBot}
          uid={openUid}
          listed={listedOpenItem}
          walk={walk}
          offline={offline}
          onBack={back}
          onColdRestoreOutcome={
            walk.coldPhase === 'cold_pending' ? walk.settleColdRestore : undefined
          }
        />
      </BotItemOwnerCheck>
    )
  }
  return (
    <div
      data-bot-items-scroller=""
      tabIndex={-1}
      // The bot row's hover card moves focus here when it opens the bot's Home.
      data-bot-home-panel=""
      // The wider left padding is the sidebar's resize grab area, 4 px clear of every row.
      // `relative`: the pinned header's sentinel sits at the scroller's top.
      className="@container scrollbar-sleek relative flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto pl-3.5 pr-2 py-3 outline-none"
      onKeyDown={search.onPanelKeyDown}
      {...gutterResize}
    >
      {/* Outside the fieldset, so its settings open offline too and say what's unavailable. */}
      <BotPanelStickyHeader>
        <div className="flex flex-col">
          <BotPanelHeader
            bot={bot}
            now={{ needsYou, working: now.working }}
            quiet={quiet}
            picture={picture}
            offline={offline}
            readOnly={readOnly}
            search={canSearch || search.open ? <BotItemsSearchButton search={search} /> : null}
            filter={
              list.read && (list.read.items.length > 0 || personPick) ? (
                <BotItemsFilterButton
                  items={list.items}
                  filter={filter}
                  onFilter={setFilter}
                  people={personPick}
                />
              ) : null
            }
          />
          <Collapse open={search.open}>
            <div className="pt-3.5">
              <BotItemsSearchBar search={search} />
            </div>
          </Collapse>
        </div>
      </BotPanelStickyHeader>
      {/* Items act for a teammate as for the owner; only the agent's settings stay the owner's. */}
      <fieldset
        disabled={offline}
        className={`contents ${search.open ? BOT_PANEL_STICKY_HEADER_SEARCH_CLEARANCE : BOT_PANEL_STICKY_HEADER_CLEARANCE}`}
      >
        {/* Each notice pads its own bottom, so this adds no gap while empty. */}
        <div className="-mb-3.5 flex flex-col">
          <CollapsePresence value={hasFilterChips ? filter : null}>
            {(shownFilter) => (
              <div className="pb-3.5">
                <BotItemsFilterChips
                  filter={shownFilter}
                  onFilter={setFilter}
                  people={personPick && { ...personPick, pick: shownPick }}
                />
              </div>
            )}
          </CollapsePresence>
          <Collapse open={Boolean(list.read && shownRead.refreshFailed)}>
            <div className="pb-3.5">
              <BotItemsReadFailed stale onRetry={shownRead.retry} />
            </div>
          </Collapse>
        </div>
        {activeProjectWorktree && !readOnly && !search.searching ? (
          <HiddenWorkerPromoteBanner worktree={activeProjectWorktree} />
        ) : null}
        {showFocusedChatWorkers && !search.searching ? <ChatWorkersActivitySections /> : null}
        {/* Asks lead Needs you in every item-read state: loading, failed or empty. */}
        <BotItemsSection
          bot={bot}
          list={isHeld ? { ...list, loadMoreClosed: null } : list}
          listKey={`${botRefKey(bot)}:${botItemsWhoseOfPick(shownPick, bot)}`}
          seenEventId={seenAtOpen}
          filter={filter}
          onFilter={setFilter}
          now={clock}
          focusUid={returnTo}
          onOpen={openListed}
          botRead={shownRead}
          asks={asks}
          offline={offline}
          focusFallback={scroll}
          scroller={scroll}
          personMark={personMark}
          teammate={teammate}
          search={{
            query: search.query,
            result: search.result,
            enterTargetUid: search.firstMatch?.uid ?? null,
            onClear: () => search.dismiss(true)
          }}
        />
        {!search.searching ? (
          <>
            <BotProjectContextChip
              bot={bot}
              readOnly={readOnly || offline}
              onOpenBotSettings={() =>
                setBotSettingsPlace('panel', { botKey: botSettingsKey(bot), page: null })
              }
            />
            <BotUpcomingSection
              bot={bot}
              rows={automationRows}
              hiddenKeys={hiddenCardKeys}
              deletion={deletion}
              panelFallback={scroll}
              upNext={activity.upNext?.state}
              hasAutomations={activity.automations.length + activity.waits.length > 0}
              hasConnectorNeed={hasConnectorNeed}
              now={clock}
            />
            {activity.upNext ? (
              <BotUpNextSection key={bot.id} bot={bot} upNext={activity.upNext} />
            ) : null}
          </>
        ) : null}
      </fieldset>
    </div>
  )
}
