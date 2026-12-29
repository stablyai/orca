import { useEffect, useMemo, useState } from 'react'
import type { BotChatTreeChat } from '../../../src/shared/bots/chat-tree/bot-chat-tree'
import { botGroupSessionIds, type BotGroup } from '../../../src/shared/bots/groups/bot-group'
import {
  botGroupItemInGroup,
  botGroupItemSource,
  botGroupNeedSource,
  botNeedChat,
  type BotScopeNeed
} from '../../../src/shared/bots/groups/bot-group-items-scope'
import type { BotItem } from '../../../src/shared/bots/items/bot-items'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { groupList } from './bot-group-operations'
import type { PhoneBot } from './core/host-bots-operations'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import type { PhoneAsk } from './items/phone-needs-you-asks'
import type { MobileBotGroupItemsRead } from './use-mobile-bot-group-items'

export const mobileGroupOwnerBadge = (bot: PhoneBot | undefined, source?: string) =>
  bot
    ? { name: bot.name, avatar: mobileBotAvatarSource(bot), ...(source ? { source } : {}) }
    : undefined

export const phoneAskToNeed = ({ open: t }: PhoneAsk): BotScopeNeed | null =>
  !t
    ? null
    : 'chat' in t
      ? t.chat.origin === 'home'
        ? { kind: 'chat' }
        : { kind: 'side-chat', sessionId: t.chat.chatId }
      : 'worker' in t
        ? {
            kind: 'session',
            row: {
              kind: 'worker',
              key: t.worker.key,
              dispatchId: t.worker.dispatchId,
              origin: { kind: 'session' }
            }
          }
        : 'access' in t
          ? { kind: 'access' }
          : 'connectors' in t
            ? { kind: 'connector' }
            : { kind: 'paired-ask' }

export const phoneAskChatId = (
  ask: PhoneAsk,
  homeChatId: string | null,
  byDispatch: ReadonlyMap<string, Pick<BotItem, 'chat' | 'madeBy'>>,
  under?: ReadonlyMap<string, BotChatTreeChat>
): string | null => {
  const need = phoneAskToNeed(ask)
  return need
    ? botNeedChat(need, {
        homeChatId,
        itemOf: (id) => byDispatch.get(id) ?? null,
        workerChatOf: (k) => under?.get(k)?.chatId ?? null
      })
    : null
}

const roomsKey = (
  g: Pick<BotGroup, 'name' | 'avatar' | 'members' | 'formerSessionIds' | 'threads'>
) => JSON.stringify([g.name, g.avatar, g.members, g.formerSessionIds, g.threads])

export function useMobileGroupList(
  visible: boolean,
  client: RpcClient | null,
  groupId: string,
  roomsReads: number,
  attempt: number
) {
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
        setAllGroups((l) => (l.map(roomsKey).join() === listed.map(roomsKey).join() ? l : listed))
        setGroupError(listed.some((e) => e.id === groupId) ? null : '')
      })
      .catch((e: unknown) => live && setGroupError(String(e)))
    return () => {
      live = false
    }
  }, [visible, client, groupId, roomsReads, attempt])
  const group = useMemo(() => allGroups.find((e) => e.id === groupId) ?? null, [allGroups, groupId])
  const groupChatIds = useMemo(
    () =>
      group ? [...new Set(botGroupSessionIds([group, ...(group.threads ?? [])]))].sort() : null,
    [group]
  )
  return { group, allGroups, groupError, groupChatIds }
}

export function useMobileGroupSources(
  { scope, group, groupChatIds, allGroups, byDispatch, workerChatByBot }: MobileBotGroupItemsRead,
  t: (k: string, f: string) => string
) {
  const groupHostId = group?.hostId ?? 'local'
  return useMemo(() => {
    const empty = () => undefined
    if (scope === 'group') {
      return { itemSourceOf: empty, askSourceOf: empty }
    }
    const labels = {
      home: t('bots.items.homeChat', 'Home Chat'),
      chatFallback: t('bots.items.chatFallback', 'Chat'),
      botSettings: t('bots.groups.items.sourceBotSettings', 'Bot settings')
    }
    const groupIds = new Set(groupChatIds ?? [])
    const ctx = { groupHostId, groupIds, hostGroups: allGroups, labels }
    const itemOf = (id: string) => byDispatch.get(id) ?? null
    return {
      itemSourceOf: (i: BotItem) =>
        botGroupItemInGroup(i, groupIds) ? undefined : botGroupItemSource(i, allGroups, labels),
      askSourceOf: (ask: PhoneAsk, bot: PhoneBot): string | undefined => {
        const need = phoneAskToNeed(ask)
        if (!need) {
          return undefined
        }
        const workers = workerChatByBot.get(bot.id)
        const open = ask.open
        const chat =
          open && 'chat' in open
            ? open.chat
            : open && 'worker' in open
              ? (workers?.get(open.worker.key) ?? null)
              : null
        const home = chat?.origin === 'home' ? chat.chatId : null
        const chatId = phoneAskChatId(ask, home, byDispatch, workers)
        const botRef = { hostId: groupHostId, chatSessionId: home }
        return botGroupNeedSource(need, botRef, ctx, { chatId, chat }, itemOf) ?? undefined
      }
    }
  }, [scope, groupHostId, groupChatIds, allGroups, byDispatch, workerChatByBot, t])
}
