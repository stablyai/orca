import React, { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { ListChecks } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { botRefKey, callBotRpc } from '@/lib/bot-hosts'
import { useBotGroups } from '@/lib/bot-group-list'
import { useNow } from '@/lib/window-activity/use-now'
import type { Bot } from '../../../../shared/bot-types'
import { botGroupSessionIds, type BotGroup } from '../../../../shared/bots/bot-group'
import {
  botGroupItemInGroup,
  botGroupItemSource,
  botGroupNeedSource,
  type BotGroupItemsScope
} from '../../../../shared/bots/bot-group-items-scope'
import { BOT_ITEM_GROUP_IDS, type BotItemFilter } from '../../../../shared/bots/bot-item-groups'
import type { BotItem } from '../../../../shared/bots/bot-items'
import { botNeedsYouCount } from '../../../../shared/bots/bot-now'
import { BotGroupPanelHeader } from './BotGroupPanelHeader'
import { useBotGroupMembers } from './use-bot-group-members'
import { BotItemsFilterButton } from './items/BotItemsFilter'
import { renderBotGroupItemsAllClear } from './items/BotItemsAllClear'
import { BotItemsList } from './items/BotItemsList'
import {
  BotGroupFacePicturesContext,
  useBotGroupFacePictures
} from './items/bot-group-face-pictures'
import { BotItemsLoading } from './items/BotItemsLoading'
import { BotItemsReadFailed } from './items/BotItemsReadFailed'
import { BotItemPane } from './items/BotItemPane'
import { useBotItemOpenRequest } from './items/bot-item-open'
import { botItemWalkReturnRow } from '../../../../shared/bots/bot-item-walk'
import { useBotItemWalkSession, useFilteredBotItemWalk } from './items/use-bot-item-walk'
import { useBotItemBackFocus } from './items/use-bot-item-back-focus'
import { useBotGroupItems } from './use-bot-group-items'
import type { BotNeedView } from './use-bot-now'
import { useRightSidebarGutterResize } from '@/components/right-sidebar/layout/right-sidebar-gutter-resize'

/** "Ana", "Ana or Bo", "Ana, Bo or Cy". */
function botNames(bots: readonly Bot[], t: Translate): string {
  const names = bots.map((bot) => bot.name)
  const last = names.pop()
  return names.length === 0
    ? (last ?? '')
    : t('bots.groups.items.orNames', '{{names}} or {{last}}', { names: names.join(', '), last })
}

// Each group's open item's member for the app session, beside the walk's own memory of the item: a
// workspace switch remounts the panel, and a paired member whose computer is offline is read only
// while held.
const heldByWalk = new Map<string, string>()

export function BotGroupItemsPanel({ group }: { group: BotGroup }): React.JSX.Element {
  const t = useTranslate()
  const walkKey = `group:${group.id}`
  const [heldKey, setHeldKey] = useState<string | null>(() => heldByWalk.get(walkKey) ?? null)
  useEffect(() => {
    if (heldKey === null) {
      heldByWalk.delete(walkKey)
    } else {
      heldByWalk.set(walkKey, heldKey)
    }
  }, [walkKey, heldKey])
  const members = useBotGroupMembers(group, heldKey)
  const session = useBotItemWalkSession(walkKey)
  const opening = session.current?.filters
  const [scope, setScopeState] = useState<BotGroupItemsScope>(opening?.scope ?? 'group')
  const [botIds, setBotIds] = useState<readonly string[] | null>(opening?.filter.botIds ?? null)
  const [needsYouOnly, setNeedsYouOnly] = useState(opening?.filter.needsYou ?? false)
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
    setBotIds(next.botIds)
    setNeedsYouOnly(next.needsYou)
  }
  const setScope = (next: BotGroupItemsScope): void => {
    setReturnTo(null)
    setScopeState(next)
  }
  const clearFilters = (): void => {
    setScope('group')
    setBotIds(null)
    setNeedsYouOnly(false)
  }
  const clock = useNow(60_000)
  const chats = opening?.groupChatIds ?? groupChatIds
  const memberChatIds = useMemo(
    () =>
      scope === 'group' ? (bot: Bot) => (bot.hostId !== group.hostId ? null : chats) : undefined,
    [group.hostId, chats, scope]
  )
  const merged = useBotGroupItems(members, filter, clock, memberChatIds)
  const allGroups = useBotGroups(scope === 'all')
  const facePictures = useBotGroupFacePictures()
  useEffect(() => facePictures.retain(members), [facePictures, members])
  const [openOwner, setOpenOwner] = useState<{
    uid: string
    hostId?: string
    botId: string
  } | null>(null)
  const walk = useFilteredBotItemWalk(merged.list, session, { filter, scope, groupChatIds: chats })
  const openItem = (uid: string, ownerBotId?: string, ownerHostId?: string): void => {
    setReturnTo(null)
    setOpenOwner(ownerBotId ? { uid, botId: ownerBotId, hostId: ownerHostId } : null)
    walk.open(uid)
  }
  useBotItemOpenRequest(group, openItem)
  const back = (): void => {
    facePictures.retryFailed()
    setOpenOwner(null)
    const left = walk.close()
    const listed = BOT_ITEM_GROUP_IDS.flatMap((id) =>
      merged.list.groups[id].map((item) => item.uid)
    )
    setReturnTo(left ? botItemWalkReturnRow(left.walk, left.uid, listed) : null)
  }
  const scroll = React.useRef<HTMLDivElement | null>(null)
  const gutterResize = useRightSidebarGutterResize(scroll)
  const filteredBots = members.filter((bot) => filter.botIds?.includes(bot.id))
  const named = [
    ...(scope === 'all' ? [t('bots.groups.items.filterEverywhere', 'Everywhere')] : []),
    ...(filteredBots.length > 0 ? [filteredBots.map((bot) => bot.name).join(', ')] : []),
    ...(filter.needsYou ? [t('bots.items.filter.needsYou', 'Needs you only')] : [])
  ].join(' · ')
  const listedOpenBot = walk.uid ? merged.botOfUid(walk.uid) : null
  const openBot = walk.uid
    ? (listedOpenBot ??
      (openOwner?.uid === walk.uid
        ? (members.find(
            (bot) =>
              bot.id === openOwner.botId &&
              (openOwner.hostId === undefined || bot.hostId === openOwner.hostId)
          ) ?? null)
        : null))
    : null
  // Keep the open item's selected uid, host and bot across list refreshes and Next until Back, deletion or member removal.
  if (walk.uid === null) {
    if (openOwner !== null) {
      setOpenOwner(null)
    }
  } else if (
    listedOpenBot &&
    (openOwner?.uid !== walk.uid ||
      openOwner.botId !== listedOpenBot.id ||
      openOwner.hostId !== listedOpenBot.hostId)
  ) {
    setOpenOwner({ uid: walk.uid, hostId: listedOpenBot.hostId, botId: listedOpenBot.id })
  }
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
  // before falling back to the list.
  const { uid: openUid, close } = walk
  const unowned = openUid !== null && openBot === null && merged.ready
  const ownerAsked = openOwner?.uid === openUid
  // Read through effect events: `close` and `members` change on unrelated renders, and re-running
  // the effect on those would cancel and repeat every ask.
  const closeItem = useEffectEvent(() => void close())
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
      closeItem()
      return
    }
    let waiting = hosts.length
    let live = true
    for (const host of hosts) {
      void callBotRpc<{ item: BotItem }>(host, 'bots.items.owner.show', {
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
            closeItem()
          }
        })
    }
    return () => {
      live = false
    }
  }, [unowned, ownerAsked, openUid])
  const asking = merged.needs.length + merged.stoppedForSignIn.length > 0
  const rows = merged.shown.length > 0 || asking
  const { botOf, needBot, needChatOf, itemOf } = merged
  const { placeOf, placed, needPlaceOf } = useMemo(() => {
    if (scope === 'group') {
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
  }, [scope, groupChatIds, group.hostId, allGroups, botOf, needBot, needChatOf, itemOf, t])
  // Offline says so elsewhere; the line leads the folded sections rather than trailing them.
  const allClear =
    merged.ready &&
    rows &&
    !filter.botIds &&
    !filter.needsYou &&
    !asking &&
    !merged.offline &&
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
    if (rows) {
      return null
    }
    if (named) {
      return (
        <div className="flex flex-col items-center gap-2 px-6 py-12 text-center text-xs text-muted-foreground">
          <ListChecks className="size-5" />
          <b className="text-[13px] font-medium text-foreground">
            {filteredBots.length > 0
              ? filter.needsYou
                ? t('bots.groups.items.emptyBotsNeedsYou', 'Nothing from {{names}} needs you', {
                    names: botNames(filteredBots, t)
                  })
                : t('bots.groups.items.emptyBots', 'No items from {{names}}', {
                    names: botNames(filteredBots, t)
                  })
              : filter.needsYou
                ? scope === 'group'
                  ? t('bots.groups.items.allClearInGroup', 'Nothing needs you in {{group}}', {
                      group: group.name
                    })
                  : t('bots.items.empty.needsYou', 'Nothing needs you.')
                : t('bots.items.empty.filtered', 'No items match.')}
          </b>
          <Button variant="outline" size="xs" onClick={clearFilters}>
            {t('bots.items.filter.clearAll', 'Clear filters')}
          </Button>
        </div>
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
      {merged.readers}
      {walk.uid && openBot ? (
        <BotItemPane
          bot={openBot}
          uid={walk.uid}
          listed={merged.shown.find((item) => item.uid === walk.uid)}
          walk={walk}
          offline={merged.offline}
          onBack={back}
          named
        />
      ) : (
        <div
          data-bot-items-scroller=""
          tabIndex={-1}
          // The wider left padding is the sidebar's resize grab area, 4 px clear of every row.
          className="@container scrollbar-sleek flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto pl-3.5 pr-2 py-3 outline-none"
          {...gutterResize}
        >
          <BotGroupPanelHeader
            group={group}
            members={members}
            needsYou={merged.needsYou}
            working={merged.working}
            next={merged.next}
            now={clock}
            filter={
              members.length > 0 ? (
                <BotItemsFilterButton
                  items={merged.shown}
                  filter={filter}
                  onFilter={setFilter}
                  group={{
                    bots: members.map((bot) => ({
                      bot,
                      count: merged.openCounts.get(bot.id) ?? 0
                    })),
                    scope: { value: scope, groupName: group.name, onChange: setScope },
                    needsYouCount: botNeedsYouCount(
                      merged.needs.length,
                      merged.list.groups.needs_you.length
                    ),
                    onClear: clearFilters,
                    named: named || null
                  }}
                />
              ) : null
            }
          />
          <fieldset disabled={merged.offline} className="contents">
            {/* A member's kept rows show while its refresh failed: say so above them, with Retry. */}
            {merged.ready && merged.failedRetry ? (
              <BotItemsReadFailed stale onRetry={merged.failedRetry} />
            ) : null}
            <BotItemsList
              allClear={
                allClear
                  ? renderBotGroupItemsAllClear(members, scope === 'group' ? group.name : undefined)
                  : null
              }
              bot={{
                foldKey: `group:${group.id}`,
                botOf: merged.botOf,
                seenOf: merged.seenOf,
                needBot: merged.needBot,
                placeOf,
                placed
              }}
              groups={merged.list.groups}
              seenEventId=""
              closedTotal={merged.list.closedTotal}
              onMoreClosed={merged.list.loadMoreClosed}
              staleDays={null}
              now={clock}
              focusUid={returnTo}
              onOpen={(item) => {
                const owner = merged.botOf(item)
                openItem(item.uid, owner?.id ?? item.owner.botId, owner?.hostId)
              }}
              asks={{
                needs: merged.needs,
                stoppedForSignIn: merged.stoppedForSignIn,
                itemOf: merged.itemOf,
                placeOf: needPlaceOf,
                stoppedPlace:
                  scope === 'all' ? t('bots.groups.items.sourceBotSettings', 'Bot settings') : null
              }}
              offline={merged.offline}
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
