import React, { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { botRefKey, callBotRpc, isSameBot } from '@/lib/bot-hosts'
import { isBotHostDown, useBotHostOffline, useLiveBotHostIds } from '@/lib/bot-host-views'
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
import type { BotNeedView } from '../needs-you/use-bot-now'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import { BotGroupItemsListView } from './BotGroupItemsListView'
import { shareGroupAvatarUploads } from '../avatars/bot-avatar-image'
import { useBotGroupMemberResolution } from './use-bot-group-members'
import { BotGroupFacePicturesContext, useBotGroupFacePictures } from './bot-group-face-pictures'
import { BotItemPane } from '../items/BotItemPane'
import { BotItemRoomContext } from '../items/links/bot-item-link-context'
import { BotItemOwnerCheck } from '../items/bot-item-owner-check'
import { useGroupItemOwnerCheck, type GroupItemOwner } from './bot-group-items-scope'
import { useBotItemsFilter } from '../items/list/use-bot-items-filter'
import { useBotItemsHeldView } from '../items/list/use-bot-items-held-view'
import { hasPendingBotItemOpenRequest, useBotItemOpenRequest } from '../items/opening/bot-item-open'
import { parseBotRefKey } from '../items/opening/bot-item-open-storage'
import { groupItemRowKey } from '../items/list/bot-items-list-owner'
import { useBotItemsSearch } from '../items/list/BotItemsSearch'
import { botItemWalkReturnRow } from '../../../../../shared/bots/items/bot-item-walk'
import { loadedBotItemWalkList, useBotItemWalk } from '../items/use-bot-item-walk'
import { useGroupOpenItemOwner } from '../items/bot-item-cold-restore'
import { useBotItemBackFocus } from '../items/use-bot-item-back-focus'
import { useBotGroupItems, type BotGroupItems } from './use-bot-group-items'
import { useBotGroupItemsScope } from './use-bot-group-items-scope'
import { useRightSidebarGutterResize } from '@/components/right-sidebar/layout/right-sidebar-gutter-resize'

// Each group's open item's member for the app session, beside the walk's own memory of the item: a
// workspace switch remounts the panel, and a paired member whose computer is offline is read only
// while held.
const heldByWalk = new Map<string, string>()

// While reloading, retained rows must still belong to the selected members.
function includesShownMembers(filter: BotItemFilter, shown: BotItemFilter): boolean {
  const selected = filter.botIds
  return selected === null || shown.botIds?.every((key) => selected.includes(key)) === true
}

// While the next scope loads, an unavailable member can leave asks even without any item rows.
function retainedGroupItems(
  source: BotGroupItems,
  selected: BotItemFilter['botIds'],
  available: (bot: Bot) => boolean
): BotGroupItems {
  const unavailable = source.reads.filter(
    ({ bot }) => !available(bot) && (selected === null || selected.includes(botRefKey(bot)))
  )
  if (unavailable.length === 0) {
    return source
  }
  const shown = source.shown.filter((item) => available(source.botOf(item)))
  const retained = new Set(shown)
  const groups = { ...source.list.groups }
  for (const id of BOT_ITEM_GROUP_IDS) {
    groups[id] = groups[id].filter((item) => retained.has(item))
  }
  const stopped = new Set(unavailable.flatMap((read) => read.stoppedForSignIn))
  return {
    ...source,
    shown,
    list: { ...source.list, groups, closedTotal: groups.closed.length },
    needs: source.needs.filter((need) => available(source.needBot(need))),
    stoppedForSignIn: source.stoppedForSignIn.filter((row) => !stopped.has(row))
  }
}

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
  const [{ botIds: memberKeys, needsYou: needsYouOnly }, setPickedFilter] =
    useBotItemsFilter(walkKey)
  // Keyed on session IDs so new chat posts/previews do not recompute filters or lists.
  const groupChatIdsKey = botGroupSessionIds([group, ...(group.threads ?? [])]).join('\n')
  const groupChatIds = useMemo(
    () => (groupChatIdsKey ? groupChatIdsKey.split('\n') : []),
    [groupChatIdsKey]
  )
  const filter: BotItemFilter = useMemo(() => {
    // Group filters use host-qualified keys. Each member reads its own items without a bot filter.
    const shown = memberKeys?.filter((key) => members.some((bot) => botRefKey(bot) === key)) ?? []
    return {
      chatIds: null,
      botIds: shown.length > 0 ? shown : null,
      needsYou: needsYouOnly
    }
  }, [memberKeys, members, needsYouOnly])
  const [returnTo, setReturnTo] = useState<string | null>(null)
  const setFilter = (next: BotItemFilter): void => {
    setReturnTo(null)
    hold()
    setPickedFilter(next)
  }
  const removeBotFilter = (key: string): void => {
    const rest = (filter.botIds ?? []).filter((entry) => entry !== key)
    setFilter({ ...filter, botIds: rest.length > 0 ? rest : null })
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
  const latest = useBotGroupItems(members, filter, clock, memberChatIds, memberKeys)
  // Another scope or Needs you only reads each member again: the last list stays up until they land.
  const currentView = { merged: latest, shownScope: scope, shownFilter: filter }
  const {
    view,
    isHeld: holding,
    hold
  } = useBotItemsHeldView(currentView, !latest.ready && !latest.failedRetry)
  const isHeld = holding && includesShownMembers(filter, view.shownFilter)
  const { merged: source, shownScope, shownFilter } = isHeld ? view : currentView
  const liveHosts = useLiveBotHostIds(isHeld)
  const available = useMemo(() => {
    const keys = new Set(
      members.filter((bot) => !isHeld || liveHosts.includes(bot.hostId)).map(botRefKey)
    )
    return (bot: Bot) => keys.has(botRefKey(bot)) && !isBotHostDown(bot.hostId)
  }, [members, isHeld, liveHosts])
  const merged = useMemo(
    () => (isHeld ? retainedGroupItems(source, shownFilter.botIds, available) : source),
    [source, isHeld, shownFilter.botIds, available]
  )
  const offline = merged.offline || latest.offline
  const allGroups = useBotGroups(shownScope === 'all')
  const pictures = useBotGroupFacePictures()
  const facePictures = useMemo(() => shareGroupAvatarUploads(pictures), [pictures])
  useEffect(() => facePictures.retain(members), [facePictures, members])
  const [openOwner, setOpenOwner] = useState<GroupItemOwner | null>(null)
  const scroll = React.useRef<HTMLDivElement | null>(null)
  const canSearch = merged.shown.length > 0
  const openRow = (item: BotItem): void => {
    const owner = merged.botOf(item)
    if (available(owner)) {
      openItem(item.uid, owner.id, owner.hostId)
    }
  }
  const search = useBotItemsSearch({
    groups: merged.list.groups,
    rowKey: merged.rowKey,
    panelRef: scroll,
    enabled: canSearch,
    canOpen: (item) => available(merged.botOf(item)),
    onOpen: offline ? undefined : openRow
  })
  const activeSearch = canSearch ? search.result : null
  const walkList = activeSearch
    ? loadedBotItemWalkList(activeSearch.groups)
    : isHeld
      ? loadedBotItemWalkList(merged.list.groups)
      : merged.list
  const walk = useBotItemWalk(walkList, walkKey, {
    groupRowKey: merged.rowKey,
    skipColdRestore: hasPendingBotItemOpenRequest(group)
  })
  const openItem = (uid: string, ownerBotId?: string, ownerHostId?: ExecutionHostId): void => {
    setReturnTo(null)
    setOpenOwner(ownerBotId ? { uid, botId: ownerBotId, hostId: ownerHostId } : null)
    walk.open(
      uid,
      ownerBotId && ownerHostId ? botRefKey({ hostId: ownerHostId, id: ownerBotId }) : undefined
    )
  }
  useBotItemOpenRequest(group, (uid, ownerBotId) => {
    const bot = merged.botOfUid(uid, group.hostId) ?? merged.botOfUid(uid)
    openItem(uid, bot?.id ?? ownerBotId, bot?.hostId)
  })
  const back = (): void => {
    facePictures.retryFailed()
    setOpenOwner(null)
    const left = walk.close()
    if (!left) {
      setReturnTo(null)
      return
    }
    const listed = BOT_ITEM_GROUP_IDS.flatMap((id) => walkList.groups[id].map(merged.rowKey))
    const key = openBot ? groupItemRowKey(botRefKey(openBot), left.uid) : left.rowKey
    setReturnTo(key ? botItemWalkReturnRow(left.walk, key, listed, left.rowKey) : null)
  }
  const gutterResize = useRightSidebarGutterResize(scroll)
  const filteredBots = members.filter((bot) => filter.botIds?.includes(botRefKey(bot)))
  const shownBots = members.filter((bot) => shownFilter.botIds?.includes(botRefKey(bot)))
  const named = [
    ...(scope === 'all' ? [t('bots.groups.items.filterEverywhere', 'Everywhere')] : []),
    ...(filteredBots.length > 0 ? [filteredBots.map((bot) => bot.name).join(', ')] : []),
    ...(filter.needsYou ? [t('bots.items.filter.needsYou', 'Needs you only')] : [])
  ].join(' · ')
  const { uid: openUid, coldPhase, close, settleColdRestore } = walk
  const ownerHost =
    parseBotRefKey(walk.ownerKey)?.hostId ??
    (openOwner?.uid === openUid ? openOwner.hostId : undefined)
  const rowBot = openUid ? merged.botOfUid(openUid, ownerHost) : null
  const { owner, listed, openBot } = useGroupOpenItemOwner(
    group,
    walk,
    members,
    rowBot,
    openOwner,
    setOpenOwner,
    latest.reads
  )
  const ownerOffline = useBotHostOffline(openBot?.hostId ?? group.hostId)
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
    const hosts = ownerAsked
      ? []
      : memberHosts().filter((bot) => !ownerHost || bot.hostId === ownerHost)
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
  }, [unowned, ownerAsked, openUid, ownerHost])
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
    activeSearch === null &&
    rows &&
    !shownFilter.botIds &&
    !shownFilter.needsYou &&
    !asking &&
    !offline &&
    !hasUnresolvedRemotes &&
    merged.list.groups.needs_you.length + merged.list.groups.working.length === 0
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
              listed={
                listed
                  ? merged.shown.find(
                      (item) => item.uid === walk.uid && isSameBot(merged.botOf(item), listed)
                    )
                  : undefined
              }
              walk={walk}
              offline={
                ownerOffline ||
                merged.reads.some((read) => isSameBot(read.bot, openBot) && read.offline)
              }
              onBack={back}
              named
              onColdRestoreOutcome={coldPhase === 'cold_pending' ? settleColdRestore : undefined}
            />
          </BotItemRoomContext>
        </BotItemOwnerCheck>
      ) : (
        <BotGroupItemsListView
          group={group}
          members={members}
          merged={merged}
          failedRetry={merged.failedRetry}
          isHeld={isHeld}
          offline={offline}
          scope={scope}
          shownScope={shownScope}
          filter={filter}
          shownFilter={shownFilter}
          filteredBots={filteredBots}
          shownBots={shownBots}
          named={named}
          activeSearch={activeSearch}
          search={search}
          allClear={allClear}
          clock={clock}
          walkKey={walkKey}
          returnTo={returnTo}
          scroll={scroll}
          gutterResize={gutterResize}
          placeOf={placeOf}
          placed={placed}
          needPlaceOf={needPlaceOf}
          onSetFilter={setFilter}
          onSetScope={setScope}
          onRemoveBotFilter={removeBotFilter}
          onClearFilters={clearFilters}
          onOpenItem={openRow}
        />
      )}
    </BotGroupFacePicturesContext.Provider>
  )
}
