import React, { useCallback, useEffect, useEffectEvent, useMemo, useState } from 'react'
import { ListChecks } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { botRefKey, callBotRpc } from '@/lib/bot-hosts'
import { useNow } from '@/lib/window-activity/use-now'
import type { Bot } from '../../../../shared/bot-types'
import { botGroupSessionIds, type BotGroup } from '../../../../shared/bots/bot-group'
import { BOT_ITEM_GROUP_IDS, type BotItemFilter } from '../../../../shared/bots/bot-item-groups'
import type { BotItem } from '../../../../shared/bots/bot-items'
import { BotGroupPanelHeader } from './BotGroupPanelHeader'
import { useBotGroupMembers } from './use-bot-group-members'
import { BotItemsFilterButton, botItemChatName } from './items/BotItemsFilter'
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
import { useBotItemWalk } from './items/use-bot-item-walk'
import { useBotItemBackFocus } from './items/use-bot-item-back-focus'
import { useBotGroupItems } from './use-bot-group-items'
import { botKeptItemsHeld, botReadCovers } from './bot-group-kept-owners'
import { useRightSidebarGutterResize } from '@/components/right-sidebar/layout/right-sidebar-gutter-resize'

/** "Ana", "Ana or Bo", "Ana, Bo or Cy". */
function botNames(bots: readonly Bot[], t: Translate): string {
  const names = bots.map((bot) => bot.name)
  const last = names.pop()
  return names.length === 0
    ? (last ?? '')
    : t('bots.groups.items.orNames', '{{names}} or {{last}}', { names: names.join(', '), last })
}

/** Whose the open item is: its member's key. */
type Held = { uid: string; key: string }

/** Member keys by item uid. */
type Owners = ReadonlyMap<string, string>

const NO_OWNERS: Owners = new Map()
const NO_UIDS: ReadonlySet<string> = new Set()
const NO_ITEMS: ReadonlyMap<string, BotItem> = new Map()

// Whose each item of each group's open walk is, as its reads last held them, for the app session under
// the walk's own key and dropped as the walk closes: a remount reopens the walk's kept item and the
// items it steps through, and this says whose each is until a read holds it again.
const ownersByWalk = new Map<string, Owners>()

export function BotGroupItemsPanel({ group }: { group: BotGroup }): React.JSX.Element {
  const t = useTranslate()
  const walkKey = `group:${group.id}`
  // The owners kept from before a remount, which of their items their member's read has held since (as
  // it last held them), and which of those a read deep enough to hold them then left out: removed.
  const [kept, setKept] = useState<Owners>(() => ownersByWalk.get(walkKey) ?? NO_OWNERS)
  const [readHeld, setReadHeld] = useState<ReadonlyMap<string, BotItem>>(NO_ITEMS)
  const [removed, setRemoved] = useState<ReadonlySet<string>>(NO_UIDS)
  const [held, setHeld] = useState<Held | null>(null)
  const members = useBotGroupMembers(group, held?.key ?? null)
  const [botIds, setBotIds] = useState<readonly string[] | null>(null)
  const [needsYouOnly, setNeedsYouOnly] = useState(false)
  const filter: BotItemFilter = useMemo(() => {
    // A member that left drops out of the filter.
    const shown = botIds?.filter((id) => members.some((bot) => bot.id === id)) ?? []
    return {
      chatIds: null,
      botIds: shown.length > 0 ? shown : null,
      needsYou: needsYouOnly
    }
  }, [botIds, members, needsYouOnly])
  const cleared: BotItemFilter = { chatIds: null, botIds: null, needsYou: false }
  const [returnTo, setReturnTo] = useState<string | null>(null)
  const setFilter = (next: BotItemFilter): void => {
    setReturnTo(null)
    setBotIds(next.botIds)
    setNeedsYouOnly(next.needsYou)
  }
  const clock = useNow(60_000)
  const merged = useBotGroupItems(members, filter, clock)
  const facePictures = useBotGroupFacePictures()
  useEffect(() => facePictures.retain(members), [facePictures, members])
  const [openOwner, setOpenOwner] = useState<{ uid: string; botId: string } | null>(null)
  const walk = useBotItemWalk(merged.list, walkKey)
  const openItem = (uid: string, ownerBotId?: string): void => {
    setReturnTo(null)
    setOpenOwner(ownerBotId ? { uid, botId: ownerBotId } : null)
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
    ...(filteredBots.length > 0 ? [filteredBots.map((bot) => bot.name).join(', ')] : []),
    ...(filter.needsYou ? [t('bots.items.filter.needsYou', 'Needs you only')] : [])
  ].join(' · ')
  const { uid: walkUid, members: walkMembers } = walk
  const { botOfUid, reads: memberReads } = merged
  // Whose the open item is as its member's read holds it, or as a chip or its computer named it.
  const readBot = walkUid
    ? (botOfUid(walkUid) ??
      (openOwner?.uid === walkUid
        ? (members.find((bot) => bot.id === openOwner.botId) ?? null)
        : null))
    : null
  // Reopened after a remount, or stepped to from there, while no read holds it (its member's kept list
  // is gone, its computer is offline, or it sits on a Closed page not read again): the member that held
  // it, so the item reads itself from its own bot and Back stays a way out. Missing list rows aren't
  // proof it's someone else's. Once a read has held it, though, a read of that member deep enough to
  // hold it again without it means it was removed: then it closes as any removed item, for good.
  const keptOwner = useCallback(
    (uid: string): string | undefined => {
      const key = kept.get(uid)
      const item = readHeld.get(uid)
      const gone =
        removed.has(uid) ||
        (item !== undefined && memberReads.some((read) => botReadCovers(read, key, item)))
      return gone ? undefined : key
    },
    [kept, readHeld, removed, memberReads]
  )
  const keptKey = walkUid !== null && !readBot ? keptOwner(walkUid) : undefined
  const heldBot = keptKey ? (members.find((bot) => botRefKey(bot) === keptKey) ?? null) : null
  const openBot = readBot ?? heldBot
  // The open item's member stays read if its computer drops, so the item stays up offline.
  const nextHeld =
    walkUid === null
      ? null
      : readBot
        ? { uid: walkUid, key: botRefKey(readBot) }
        : keptKey
          ? { uid: walkUid, key: keptKey }
          : held?.uid === walkUid && !removed.has(walkUid)
            ? held
            : null
  if (nextHeld?.uid !== held?.uid || nextHeld?.key !== held?.key) {
    setHeld(nextHeld)
  }
  // Note each kept item its member's read holds (open or not, at its latest copy), and each of those a
  // deep enough read then leaves out.
  const seen = useMemo(() => {
    if (walkUid === null || kept.size === 0) {
      return null
    }
    return {
      held: botKeptItemsHeld(kept, readHeld, memberReads),
      gone: [...readHeld].flatMap(([uid, item]) =>
        !removed.has(uid) &&
        botOfUid(uid) === null &&
        memberReads.some((read) => botReadCovers(read, kept.get(uid), item))
          ? [uid]
          : []
      )
    }
  }, [walkUid, kept, readHeld, removed, botOfUid, memberReads])
  if (walkUid === null) {
    // Closing the walk spends every kept owner.
    if (kept.size > 0 || readHeld.size > 0 || removed.size > 0) {
      setKept(NO_OWNERS)
      setReadHeld(NO_ITEMS)
      setRemoved(NO_UIDS)
    }
  } else if (seen) {
    if (seen.held.size > 0) {
      setReadHeld(new Map([...readHeld, ...seen.held]))
    }
    if (seen.gone.length > 0) {
      setRemoved(new Set([...removed, ...seen.gone]))
    }
  }
  useEffect(() => {
    if (walkUid === null) {
      ownersByWalk.delete(walkKey)
      return
    }
    const owners = new Map<string, string>()
    for (const uid of [walkUid, ...walkMembers]) {
      const bot = botOfUid(uid)
      const key = bot ? botRefKey(bot) : uid === held?.uid ? held.key : keptOwner(uid)
      if (key) {
        owners.set(uid, key)
      }
    }
    ownersByWalk.set(walkKey, owners)
  }, [walkKey, walkUid, walkMembers, botOfUid, held, keptOwner])
  useBotItemBackFocus(openBot !== null, scroll)
  // An item no member read holds once every read has landed and no member held it (its owner left
  // or moved hosts, an older Closed one outside the loaded pages, or reopened after the panel
  // remounted) asks each member's computer whose it is before falling back to the list.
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
            setOpenOwner({ uid: openUid, botId })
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
  // Keep row placement stable until the group changes.
  const { placeOf, placed } = useMemo(() => {
    const groupIds = new Set(botGroupSessionIds([group, ...(group.threads ?? [])]))
    // A chat filter shows only the group's own chats, so then no row names another.
    const outsideGroup = (item: BotItem): boolean => !groupIds.has(item.chat.id)
    return {
      placeOf: (item: BotItem): string | null =>
        outsideGroup(item) ? botItemChatName(item.chat, t) : null,
      placed: outsideGroup
    }
  }, [group, t])
  // Offline says so elsewhere; the line leads the folded sections rather than trailing them.
  const allClear =
    merged.ready &&
    rows &&
    !named &&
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
                ? t('bots.items.empty.needsYou', 'Nothing needs you.')
                : t('bots.items.empty.filtered', 'No items match.')}
          </b>
          <Button variant="outline" size="xs" onClick={() => setFilter(cleared)}>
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
                    cleared,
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
              allClear={allClear ? renderBotGroupItemsAllClear(members) : null}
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
              onOpen={(item) => openItem(item.uid)}
              asks={{
                needs: merged.needs,
                stoppedForSignIn: merged.stoppedForSignIn,
                itemOf: merged.itemOf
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
