import { useEffect, useMemo, useState } from 'react'
import type { BotChatTreeChat } from '../../../src/shared/bots/bot-chat-tree'
import { botGroupSessionIds, type BotGroup } from '../../../src/shared/bots/bot-group'
import {
  botGroupChatSource,
  botGroupItemSource,
  botWorkerChatMap
} from '../../../src/shared/bots/bot-group-items-scope'
import { botItemsByDispatch } from '../../../src/shared/bots/bot-item-groups'
import type { BotItem } from '../../../src/shared/bots/bot-items'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { groupList } from './bot-group-operations'
import type { PhoneBot } from './host-bots-operations'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import type { PhoneAsk } from './items/phone-needs-you-asks'
import type { MobileBotGroupItemsRead } from './use-mobile-bot-group-items'

export const mobileGroupOwnerBadge = (bot: PhoneBot | undefined, source?: string) =>
  bot
    ? { name: bot.name, avatar: mobileBotAvatarSource(bot), ...(source ? { source } : {}) }
    : undefined

const roomsKey = (g: BotGroup) => JSON.stringify([g.name, g.members, g.formerSessionIds, g.threads])

export function useMobileGroupList(
  visible: boolean,
  client: RpcClient | null,
  groupId: string,
  roomsReads: number,
  attempt: number
) {
  const [group, setGroup] = useState<BotGroup | null>(null)
  const [allGroups, setAllGroups] = useState<readonly BotGroup[]>([])
  const [groupError, setGroupError] = useState<string | null>(null)
  useEffect(() => {
    if (!visible || !client) {
      return
    }
    let live = true
    void groupList
      .request(client, undefined)
      .then((reply) => {
        if (!live) {
          return
        }
        const listed = groupList.interpret(reply).groups
        const next = listed.find((e) => e.id === groupId)
        setAllGroups((l) => (l.map(roomsKey).join() === listed.map(roomsKey).join() ? l : listed))
        setGroup((l) => (l && next && roomsKey(l) === roomsKey(next) ? l : (next ?? null)))
        setGroupError(next ? null : '')
      })
      .catch((e: unknown) => live && setGroupError(String(e)))
    return () => {
      live = false
    }
  }, [visible, client, groupId, roomsReads, attempt])
  return {
    group,
    allGroups,
    groupError,
    groupChatIds: group ? botGroupSessionIds([group, ...(group.threads ?? [])]) : null
  }
}

export function filterPhoneGroupAsks(
  all: readonly PhoneAsk[],
  chatIds: readonly string[] | null,
  chats: readonly BotChatTreeChat[] | null,
  allItems: readonly BotItem[] | undefined
): readonly PhoneAsk[] {
  if (!chatIds) {
    return all
  }
  const byDispatch = botItemsByDispatch(allItems ?? [])
  const under = botWorkerChatMap(chats ?? [])
  return all.filter(({ open: t }) => {
    const id = !t
      ? null
      : 'chat' in t
        ? t.chat.chatId
        : 'worker' in t
          ? ((t.worker.dispatchId ? byDispatch.get(t.worker.dispatchId)?.chat.id : undefined) ??
            under.get(t.worker.key)?.chatId)
          : null
    return id != null && chatIds.includes(id)
  })
}

export function useMobileGroupSources(
  read: MobileBotGroupItemsRead,
  t: (k: string, f: string) => string
) {
  return useMemo(() => {
    const empty = () => undefined
    if (read.scope === 'group') {
      return { itemSourceOf: empty, askSourceOf: empty }
    }
    const lb = {
      home: t('bots.items.homeChat', 'Home Chat'),
      chatFallback: t('bots.items.chatFallback', 'Chat'),
      botSettings: t('bots.groups.items.sourceBotSettings', 'Bot settings')
    }
    const ids = new Set(read.groupChatIds ?? [])
    const itemSrc = (i: BotItem) =>
      ids.has(i.chat.id) ? undefined : botGroupItemSource(i, read.allGroups, lb)
    const chatSrc = (c: BotChatTreeChat | null) =>
      !c || ids.has(c.chatId)
        ? undefined
        : (botGroupChatSource(c.chatId, c, read.allGroups, null, lb) ?? undefined)
    return {
      itemSourceOf: itemSrc,
      askSourceOf: ({ open: target }: PhoneAsk, bot: PhoneBot): string | undefined => {
        if (!target) {
          return undefined
        }
        if ('chat' in target) {
          return chatSrc(target.chat)
        }
        if (!('worker' in target)) {
          return lb.botSettings
        }
        const item = target.worker.dispatchId ? read.byDispatch.get(target.worker.dispatchId) : null
        return item
          ? itemSrc(item)
          : chatSrc(read.workerChatByBot.get(bot.id)?.get(target.worker.key) ?? null)
      }
    }
  }, [read.scope, read.groupChatIds, read.allGroups, read.byDispatch, read.workerChatByBot, t])
}
