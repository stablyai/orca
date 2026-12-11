import React, { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { ListChecks } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { botRefKey, isSameBot, type BotRef } from '@/lib/bot-hosts'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useNow } from '@/lib/window-activity/use-now'
import type { Bot } from '../../../../shared/bot-types'
import { botGroupSessionIds, type BotGroup } from '../../../../shared/bots/bot-group'
import { BOT_ITEM_GROUP_IDS, type BotItemFilter } from '../../../../shared/bots/bot-item-groups'
import type { BotItem } from '../../../../shared/bots/bot-items'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { BotGroupPanelHeader } from './BotGroupPanelHeader'
import { findBotGroupMemberRef } from './bot-group-members-dialog-roster'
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
import type { RecoverMissingBotItem } from './items/use-bot-item-view'
import {
  showGroupBotItem,
  useBotItemOpenRequest,
  type ItemOpenOwnership
} from './items/bot-item-open'
import { botItemWalkReturnRow } from '../../../../shared/bots/bot-item-walk'
import { useBotItemWalk } from './items/use-bot-item-walk'
import { useBotItemBackFocus } from './items/use-bot-item-back-focus'
import { useBotGroupItems } from './use-bot-group-items'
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
  const walkKey = `group:${botRefKey(group)}`
  const [heldKey, setHeldKey] = useState<string | null>(() => heldByWalk.get(walkKey) ?? null)
  useEffect(() => {
    if (heldKey === null) {
      heldByWalk.delete(walkKey)
    } else {
      heldByWalk.set(walkKey, heldKey)
    }
  }, [walkKey, heldKey])
  const members = useBotGroupMembers(group, heldKey)
  const [botIds, setBotIds] = useState<readonly string[] | null>(null)
  const [needsYouOnly, setNeedsYouOnly] = useState(false)
  const filter: BotItemFilter = useMemo(() => {
    // A member that left drops out of the filter.
    const shown = botIds?.filter((id) => members.some((bot) => botRefKey(bot) === id)) ?? []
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
  const [openTarget, setOpenTarget] = useState<{
    uid: string
    hostId: ExecutionHostId
    owner?: BotRef
    formerOwner?: BotRef
  } | null>(null)
  const walk = useBotItemWalk(merged.list, walkKey)
  const openItem = (uid: string, ownership?: ItemOpenOwnership): void => {
    setReturnTo(null)
    const { owner, ownerHint, ownerBotId } = ownership ?? {}
    const hint = ownerHint ?? (ownerBotId ? findBotGroupMemberRef(group, ownerBotId) : null)
    const hostId = owner?.hostId ?? hint?.hostId
    setOpenTarget(hostId ? { uid, hostId, owner } : null)
    walk.open(uid)
  }
  useBotItemOpenRequest(group, openItem)
  const back = (): void => {
    facePictures.retryFailed()
    setOpenTarget(null)
    const left = walk.close()
    const listed = BOT_ITEM_GROUP_IDS.flatMap((id) =>
      merged.list.groups[id].map((item) => item.uid)
    )
    setReturnTo(left ? botItemWalkReturnRow(left.walk, left.uid, listed) : null)
  }
  const scroll = React.useRef<HTMLDivElement | null>(null)
  const gutterResize = useRightSidebarGutterResize(scroll)
  const filteredBots = members.filter((bot) => filter.botIds?.includes(botRefKey(bot)))
  const named = [
    ...(filteredBots.length > 0 ? [filteredBots.map((bot) => bot.name).join(', ')] : []),
    ...(filter.needsYou ? [t('bots.items.filter.needsYou', 'Needs you only')] : [])
  ].join(' · ')
  const target = openTarget?.uid === walk.uid ? openTarget : null
  const proven = target?.owner
  const loaded = walk.uid ? merged.botOfUid(walk.uid, target?.hostId) : null
  // A kept list can still name an owner the host has just ruled out.
  const current = loaded && (!target?.formerOwner || !isSameBot(loaded, target.formerOwner))
  const openBot =
    (current ? loaded : null) ?? members.find((bot) => proven && isSameBot(bot, proven)) ?? null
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
  const targetHost = target?.hostId
  const unowned = openUid !== null && openBot === null && (targetHost !== undefined || merged.ready)
  // Read through effect events: `close` and `members` change on unrelated renders, and re-running
  // the effect on those would cancel and repeat every ask.
  const closeItem = useEffectEvent(() => void close())
  const memberHosts = useEffectEvent(() => [...new Set(members.map((bot) => bot.hostId))])
  const readOnHost = useEffectEvent((hostId: ExecutionHostId, uid: string) =>
    showGroupBotItem(hostId, uid, members)
  )
  const memberOn = useEffectEvent((ref: BotRef) => members.some((bot) => isSameBot(bot, ref)))
  useEffect(() => {
    if (!unowned || openUid === null) {
      return
    }
    const hosts = memberHosts().filter((hostId) => !targetHost || hostId === targetHost)
    if (hosts.length === 0) {
      closeItem()
      return
    }
    let waiting = hosts.length
    let live = true
    for (const hostId of hosts) {
      void readOnHost(hostId, openUid)
        .catch(() => null)
        .then((shown) => {
          if (!live) {
            return
          }
          waiting -= 1
          if (shown && memberOn(shown.owner)) {
            live = false
            setOpenTarget({ uid: openUid, hostId, owner: shown.owner })
          } else if (waiting === 0) {
            closeItem()
          }
        })
    }
    return () => {
      live = false
    }
  }, [unowned, targetHost, openUid])
  const acceptRecovered = useLatestHandler(
    (bot: BotRef, uid: string, shown: Awaited<ReturnType<typeof showGroupBotItem>>) => {
      if (uid !== walk.uid) {
        return null
      }
      if (!shown || !members.some((member) => isSameBot(member, shown.owner))) {
        close()
        return null
      }
      if (isSameBot(bot, shown.owner)) {
        return shown.page
      }
      setOpenTarget({ uid, hostId: bot.hostId, owner: shown.owner, formerOwner: bot })
      return null
    }
  )
  const recoverMissing: RecoverMissingBotItem = async (bot, uid, stillCurrent) => {
    const shown = await showGroupBotItem(bot.hostId, uid, members)
    return stillCurrent() ? acceptRecovered(bot, uid, shown) : null
  }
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
          listed={merged.shown.find(
            (item) => item.uid === walk.uid && isSameBot(merged.botOf(item), openBot)
          )}
          walk={walk}
          offline={merged.offline}
          onBack={back}
          recoverMissing={recoverMissing}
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
                      count: merged.openCounts.get(botRefKey(bot)) ?? 0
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
