import React, { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { ListChecks } from 'lucide-react'
import { Collapse } from '@/components/ui/collapse'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { botRefKey, callBotRpc, isSameBot } from '@/lib/bot-hosts'
import { useBotGroups } from '@/lib/bot-group-list'
import { useNow } from '@/lib/window-activity/use-now'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../../shared/bot-types'
import { botGroupSessionIds, type BotGroup } from '../../../../../shared/bots/groups/bot-group'
import {
  botGroupItemInGroup,
  botGroupItemSource,
  botGroupNeedSource,
  type BotGroupItemsScope
} from '../../../../../shared/bots/groups/bot-group-items-scope'
import {
  BOT_ITEM_GROUP_IDS,
  BOT_ITEM_NO_FILTER,
  type BotItemFilter
} from '../../../../../shared/bots/bot-item-groups'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import { botNeedWaits, botNeedsYouCount } from '../../../../../shared/bots/needs-you/bot-now'
import { BotGroupItemsFilteredEmpty } from './BotGroupItemsFilteredEmpty'
import {
  BOT_PANEL_STICKY_HEADER_CLEARANCE,
  BOT_PANEL_STICKY_HEADER_SEARCH_CLEARANCE,
  BotPanelStickyHeader
} from '../panel/BotPanelStickyHeader'
import {
  BotItemsSearchBar,
  BotItemsSearchButton,
  useBotItemsSearch,
  type BotItemsSearch
} from '../items/list/BotItemsSearch'
import { BotItemsSearchEmpty } from '../items/list/BotItemsSection'
import { BotGroupPanelHeader, BotGroupFilterChips } from './BotGroupPanelHeader'
import { shareGroupAvatarUploads } from '../avatars/bot-avatar-image'
import { useBotGroupMemberResolution } from './use-bot-group-members'
import { BotItemsFilterButton } from '../items/list/BotItemsFilter'
import { renderBotGroupItemsAllClear } from '../items/list/BotItemsAllClear'
import { BotItemsList } from '../items/list/BotItemsList'
import { BotGroupFacePicturesContext, useBotGroupFacePictures } from './bot-group-face-pictures'
import { BotItemsLoading } from '../items/list/BotItemsLoading'
import { BotItemsReadFailed } from '../items/list/BotItemsReadFailed'
import { BotItemPane } from '../items/BotItemPane'
import { BotItemRoomContext } from '../items/links/bot-item-link-context'
import { BotItemOwnerCheck } from '../items/bot-item-owner-check'
import { useGroupItemOwnerCheck, type GroupItemOwner } from './bot-group-items-scope'
import { useBotItemsFilter } from '../items/list/use-bot-items-filter'
import { useBotItemsHeldView } from '../items/list/use-bot-items-held-view'
import { hasPendingBotItemOpenRequest, useBotItemOpenRequest } from '../items/opening/bot-item-open'
import { botItemWalkReturnRow } from '../../../../../shared/bots/items/bot-item-walk'
import { loadedBotItemWalkList, useBotItemWalk } from '../items/use-bot-item-walk'
import { useGroupOpenItemOwner } from '../items/bot-item-cold-restore'
import { useBotItemBackFocus } from '../items/use-bot-item-back-focus'
import { useBotGroupItems, type BotGroupItems } from './use-bot-group-items'
import { useBotGroupItemsScope } from './use-bot-group-items-scope'
import type { BotNeedView } from '../needs-you/use-bot-now'
import { useRightSidebarGutterResize } from '@/components/right-sidebar/layout/right-sidebar-gutter-resize'

// Each group's open item's member for the app session, beside the walk's own memory of the item: a
// workspace switch remounts the panel, and a paired member whose computer is offline is read only
// while held.
const heldByWalk = new Map<string, string>()

export function BotGroupItemsPanel({ group }: { group: BotGroup }): React.JSX.Element {
  const t = useTranslate()
  const walkKey = `group:${botRefKey(group)}`
  const [heldKey, setHeldKey] = useState<string | null>(() => heldByWalk.get(walkKey) ?? null)
  useEffect(() => {
    if (heldKey === null) {
      heldByWalk.delete(walkKey)
    } else {
      heldByWalk.set(walkKey, heldKey)
    }
  }, [walkKey, heldKey])
  const { members, hasUnresolvedRemotes } = useBotGroupMemberResolution(group, heldKey)
  const [scope, setScopeState] = useBotGroupItemsScope(group)
  const [{ botIds, needsYou: needsYouOnly }, setPickedFilter] = useBotItemsFilter(walkKey)
  // Keyed on session IDs so new chat posts/previews do not recompute filters or lists.
  const groupChatIdsKey = botGroupSessionIds([group, ...(group.threads ?? [])]).join('\n')
  const groupChatIds = useMemo(
    () => (groupChatIdsKey ? groupChatIdsKey.split('\n') : []),
    [groupChatIdsKey]
  )
  const filter: BotItemFilter = useMemo(() => {
    // A member that left drops out of the filter.
    const shown = botIds?.filter((id) => members.some((bot) => bot.id === id)) ?? []
    return {
      chatIds: null,
      botIds: shown.length > 0 ? shown : null,
      needsYou: needsYouOnly
    }
  }, [botIds, members, needsYouOnly])
  const [returnTo, setReturnTo] = useState<string | null>(null)
  const setFilter = (next: BotItemFilter): void => {
    setReturnTo(null)
    hold()
    setPickedFilter(next)
  }
  const setScope = (next: BotGroupItemsScope): void => {
    setReturnTo(null)
    hold()
    setScopeState(next)
  }
  const clearFilters = (): void => {
    setScope('group')
    setPickedFilter(BOT_ITEM_NO_FILTER)
  }
  const clock = useNow(60_000)
  const memberChatIds = useMemo(
    () =>
      scope === 'group'
        ? (bot: Bot) => (bot.hostId !== group.hostId ? null : groupChatIds)
        : undefined,
    [group.hostId, groupChatIds, scope]
  )
  const latest = useBotGroupItems(members, filter, clock, memberChatIds, botIds)
  // Another scope or Needs you only reads each member again: the last list stays up until they land.
  const {
    view: { merged, shownScope, shownFilter },
    isHeld,
    hold
  } = useBotItemsHeldView(
    { merged: latest, shownScope: scope, shownFilter: filter },
    !latest.ready && !latest.failedRetry
  )
  const offline = merged.offline || latest.offline
  const allGroups = useBotGroups(shownScope === 'all')
  const pictures = useBotGroupFacePictures()
  const facePictures = useMemo(() => shareGroupAvatarUploads(pictures), [pictures])
  useEffect(() => facePictures.retain(members), [facePictures, members])
  const [openOwner, setOpenOwner] = useState<GroupItemOwner | null>(null)
  const scroll = React.useRef<HTMLDivElement | null>(null)
  const canSearch = merged.shown.length > 0
  const search = useBotItemsSearch({
    groups: merged.list.groups,
    panelRef: scroll,
    enabled: canSearch,
    onOpen: offline ? undefined : (item) => openListed(item)
  })
  const groups = (search.result ?? merged.list).groups
  const walk = useBotItemWalk(
    isHeld || search.result ? loadedBotItemWalkList(groups) : merged.list,
    walkKey,
    { skipColdRestore: hasPendingBotItemOpenRequest(group) }
  )
  const openItem = (uid: string, ownerBotId?: string, ownerHostId?: ExecutionHostId): void => {
    setReturnTo(null)
    setOpenOwner(ownerBotId ? { uid, botId: ownerBotId, hostId: ownerHostId } : null)
    walk.open(
      uid,
      ownerBotId && ownerHostId ? botRefKey({ hostId: ownerHostId, id: ownerBotId }) : undefined
    )
  }
  const openListed = (item: BotItem): void => {
    const owner = merged.botOf(item)
    openItem(item.uid, owner.id, owner.hostId)
  }
  useBotItemOpenRequest(group, (uid, ownerBotId) => openItem(uid, ownerBotId))
  const back = (): void => {
    facePictures.retryFailed()
    setOpenOwner(null)
    const left = walk.close()
    const listed = BOT_ITEM_GROUP_IDS.flatMap((id) => groups[id].map((item) => item.uid))
    setReturnTo(left ? botItemWalkReturnRow(left.walk, left.uid, listed) : null)
  }
  const gutterResize = useRightSidebarGutterResize(scroll)
  const shownBots = members.filter((bot) => shownFilter.botIds?.includes(bot.id))
  const { uid: openUid, coldPhase, close, settleColdRestore } = walk
  const rowBot = openUid ? merged.botOfUid(openUid) : null
  const { owner, listed, openBot } = useGroupOpenItemOwner(
    group,
    walk,
    members,
    rowBot,
    openOwner,
    setOpenOwner,
    latest.reads
  )
  // The open item's member stays read if its computer drops, so the item stays up offline.
  // Held from before a remount, its read may no longer hold the item (its kept list was let go, or
  // the item sits on a Closed page not read again): offline it can't, so it's let go, the item
  // closes as any no read holds, and the list stays usable.
  const heldLost =
    openBot === null && merged.reads.some((read) => read.offline && botRefKey(read.bot) === heldKey)
  const nextHeldKey = walk.uid === null || heldLost ? null : openBot ? botRefKey(openBot) : heldKey
  if (nextHeldKey !== heldKey) {
    setHeldKey(nextHeldKey)
  }
  useBotItemBackFocus(openBot !== null, scroll)
  // An item outside the loaded pages (an older Closed one) asks each member's computer whose it is
  // before falling back to the list. Cold restores bypass all-host fan-out using the saved ownerKey.
  const unowned =
    openUid !== null && openBot === null && coldPhase !== 'cold_pending' && merged.ready
  const ownerAsked = owner !== null
  // Read through effect events: `close` and `members` change on unrelated renders, and re-running
  // the effect on those would cancel and repeat every ask.
  const closeUnownedItem = useEffectEvent(() => void close({ automatic: true }))
  const memberHosts = useEffectEvent(() => [
    ...new Map(members.map((bot) => [bot.hostId, bot])).values()
  ])
  const memberOn = useEffectEvent((hostId: string, botId: string) =>
    members.some((bot) => bot.id === botId && bot.hostId === hostId)
  )
  useEffect(() => {
    if (!unowned || openUid === null) {
      return
    }
    const hosts = ownerAsked ? [] : memberHosts()
    if (hosts.length === 0) {
      closeUnownedItem()
      return
    }
    let waiting = hosts.length
    let live = true
    for (const host of hosts) {
      void callBotRpc<'bots.items.owner.show', { item: object }>(host, 'bots.items.owner.show', {
        item: openUid,
        newest: true
      })
        .catch(() => null)
        .then((shown) => {
          if (!live) {
            return
          }
          waiting -= 1
          const botId = shown?.item.owner.botId ?? null
          // Only its own computer says whose an item is.
          if (botId !== null && memberOn(host.hostId, botId)) {
            live = false
            setOpenOwner({ uid: openUid, hostId: host.hostId, botId })
          } else if (waiting === 0) {
            closeUnownedItem()
          }
        })
    }
    return () => {
      live = false
    }
  }, [unowned, ownerAsked, openUid])
  const missing =
    !rowBot &&
    owner?.listed === true &&
    openBot !== null &&
    merged.reads.some((read) => isSameBot(read.bot, openBot) && read.itemsFresh && !read.offline)
  const checkOwner = useGroupItemOwnerCheck(openUid, openBot, missing, setOpenOwner)
  const asking = merged.needs.length + merged.stoppedForSignIn.length > 0
  const rows = merged.shown.length > 0 || asking
  const { botOf, needBot, needChatOf, itemOf } = merged
  const { placeOf, placed, needPlaceOf } = useMemo(() => {
    if (shownScope === 'group') {
      return { placeOf: () => null, placed: null, needPlaceOf: null }
    }
    const groupIds = new Set(groupChatIds)
    const labels = {
      home: t('bots.items.homeChat', 'Home Chat'),
      chatFallback: t('bots.items.chatFallback', 'Chat'),
      botSettings: t('bots.groups.items.sourceBotSettings', 'Bot settings')
    }
    const onHost = (hostId?: string) =>
      hostId ? allGroups.filter((e) => e.hostId === hostId) : allGroups
    const outside = (item: BotItem) =>
      botOf(item)?.hostId !== group.hostId || !botGroupItemInGroup(item, groupIds)
    return {
      placeOf: (item: BotItem) =>
        outside(item) ? botGroupItemSource(item, onHost(botOf(item)?.hostId), labels) : null,
      placed: outside,
      needPlaceOf: (need: BotNeedView) => {
        const b = needBot(need)
        const ctx = { groupHostId: group.hostId, groupIds, hostGroups: onHost(b.hostId), labels }
        return botGroupNeedSource(need, b, ctx, needChatOf(need), itemOf)
      }
    }
  }, [shownScope, groupChatIds, group.hostId, allGroups, botOf, needBot, needChatOf, itemOf, t])
  // Offline says so elsewhere; the line leads the folded sections rather than trailing them.
  const allClear =
    merged.ready &&
    !search.searching &&
    rows &&
    !shownFilter.botIds &&
    !shownFilter.needsYou &&
    !asking &&
    !offline &&
    !hasUnresolvedRemotes &&
    merged.list.groups.needs_you.length + merged.list.groups.working.length === 0
  const note = (): React.ReactNode => {
    if (members.length === 0) {
      return null
    }
    if (merged.failedRetry && !merged.ready) {
      return <BotItemsReadFailed onRetry={merged.failedRetry} />
    }
    if (!merged.ready) {
      return rows ? null : <BotItemsLoading />
    }
    if (search.result) {
      return search.result.matches.size === 0 ? (
        <BotItemsSearchEmpty query={search.query} onClear={() => search.dismiss(true)} />
      ) : null
    }
    if (rows) {
      return null
    }
    if (shownScope === 'all' || shownBots.length > 0 || shownFilter.needsYou) {
      return (
        <BotGroupItemsFilteredEmpty
          bots={shownBots}
          needsYou={shownFilter.needsYou}
          groupName={shownScope === 'group' ? group.name : null}
          onClear={clearFilters}
        />
      )
    }
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-12 text-center text-xs text-muted-foreground">
        <ListChecks className="size-5" />
        <b className="text-[13px] font-medium text-foreground">
          {t('bots.groups.items.emptyTitle', 'No items from this group yet')}
        </b>
        <Button variant="outline" size="xs" onClick={() => setScope('all')}>
          {t('bots.groups.items.showEverywhere', 'Show everywhere')}
        </Button>
      </div>
    )
  }
  // The readers stay mounted in one place across list and item: the item's walk and bot come from them.
  return (
    <BotGroupFacePicturesContext.Provider value={facePictures}>
      {latest.readers}
      {walk.uid && openBot ? (
        <BotItemOwnerCheck value={checkOwner}>
          <BotItemRoomContext value={group}>
            <BotItemPane
              bot={openBot}
              uid={walk.uid}
              listed={listed ? merged.shown.find((item) => item.uid === walk.uid) : undefined}
              walk={walk}
              offline={merged.reads.some((read) => isSameBot(read.bot, openBot) && read.offline)}
              onBack={back}
              named
              onColdRestoreOutcome={coldPhase === 'cold_pending' ? settleColdRestore : undefined}
            />
          </BotItemRoomContext>
        </BotItemOwnerCheck>
      ) : (
        <div
          data-bot-items-scroller=""
          tabIndex={-1}
          // The wider left padding is the sidebar's resize grab area, 4 px clear of every row.
          className="@container scrollbar-sleek relative flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto pl-3.5 pr-2 py-3 outline-none"
          onKeyDown={search.onPanelKeyDown}
          {...gutterResize}
        >
          <GroupItemsHeader
            group={group}
            members={members}
            merged={merged}
            clock={clock}
            search={canSearch || search.open ? search : null}
            filter={filter}
            scope={scope}
            setFilter={setFilter}
            setScope={setScope}
            clearFilters={clearFilters}
          />
          <fieldset
            disabled={offline}
            className={`contents ${search.open ? BOT_PANEL_STICKY_HEADER_SEARCH_CLEARANCE : BOT_PANEL_STICKY_HEADER_CLEARANCE}`}
          >
            {/* A member's kept rows show while its refresh failed: say so above them, with Retry. */}
            {merged.ready && merged.failedRetry ? (
              <BotItemsReadFailed stale onRetry={merged.failedRetry} />
            ) : null}
            <BotItemsList
              allClear={
                allClear
                  ? renderBotGroupItemsAllClear(
                      members,
                      shownScope === 'group' ? group.name : undefined
                    )
                  : null
              }
              bot={{
                foldKey: walkKey,
                botOf: merged.botOf,
                seenOf: merged.seenOf,
                needBot: merged.needBot,
                placeOf,
                placed
              }}
              groups={groups}
              searchMatches={search.result?.matches ?? null}
              enterTargetUid={search.firstMatch?.uid ?? null}
              numberItems={merged.shown}
              listKey={`${walkKey}:${shownScope}`}
              seenEventId=""
              closedTotal={merged.list.closedTotal}
              onMoreClosed={isHeld ? null : merged.list.loadMoreClosed}
              staleDays={null}
              now={clock}
              focusUid={returnTo}
              onOpen={openListed}
              asks={{
                needs: merged.needs,
                stoppedForSignIn: merged.stoppedForSignIn,
                itemOf: merged.itemOf,
                placeOf: needPlaceOf,
                stoppedPlace:
                  shownScope === 'all'
                    ? t('bots.groups.items.sourceBotSettings', 'Bot settings')
                    : null
              }}
              offline={offline}
              focusFallback={scroll}
              scroller={scroll}
            />
            {note()}
          </fieldset>
        </div>
      )}
    </BotGroupFacePicturesContext.Provider>
  )
}

function GroupItemsHeader({
  group,
  members,
  merged,
  clock,
  search,
  filter,
  scope,
  setFilter,
  setScope,
  clearFilters
}: {
  group: BotGroup
  members: readonly Bot[]
  merged: BotGroupItems
  clock: number
  search: BotItemsSearch | null
  filter: BotItemFilter
  scope: BotGroupItemsScope
  setFilter: (filter: BotItemFilter) => void
  setScope: (scope: BotGroupItemsScope) => void
  clearFilters: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const filteredBots = members.filter((bot) => filter.botIds?.includes(bot.id))

  const named = [
    ...(scope === 'all' ? [t('bots.groups.items.filterEverywhere', 'Everywhere')] : []),
    ...(filteredBots.length > 0 ? [filteredBots.map((bot) => bot.name).join(', ')] : []),
    ...(filter.needsYou ? [t('bots.items.filter.needsYou', 'Needs you only')] : [])
  ].join(' · ')

  const removeBot = (id: string): void => {
    const remaining = filter.botIds?.filter((botId) => botId !== id)
    setFilter({ ...filter, botIds: remaining?.length ? remaining : null })
  }
  return (
    <>
      <BotPanelStickyHeader>
        <div className="flex flex-col">
          <BotGroupPanelHeader
            group={group}
            members={members}
            needsYou={merged.needsYou}
            working={merged.working}
            countedSessions={merged.countedSessions}
            next={merged.next}
            now={clock}
            search={search ? <BotItemsSearchButton search={search} /> : null}
            filter={
              members.length > 0 ? (
                <BotItemsFilterButton
                  items={merged.shown}
                  filter={filter}
                  onFilter={setFilter}
                  group={{
                    bots: members.map((bot) => ({
                      bot,
                      count: merged.openCounts.get(botRefKey(bot)) ?? 0
                    })),
                    scope: { value: scope, groupName: group.name, onChange: setScope },
                    needsYouCount: botNeedsYouCount(
                      merged.needs.filter(botNeedWaits).length,
                      merged.list.groups.needs_you.length
                    ),
                    onClear: clearFilters,
                    named: named || null
                  }}
                />
              ) : null
            }
          />

          {search ? (
            <Collapse open={search.open}>
              <div className="pt-3.5">
                <BotItemsSearchBar search={search} />
              </div>
            </Collapse>
          ) : null}
        </div>
      </BotPanelStickyHeader>
      <BotGroupFilterChips
        onReturnToGroup={scope === 'all' ? () => setScope('group') : undefined}
        selected={{ bots: filteredBots, onRemove: removeBot }}
      />
    </>
  )
}
