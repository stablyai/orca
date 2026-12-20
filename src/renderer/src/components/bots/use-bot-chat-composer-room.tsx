import { useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { botRefKey, isSameBot } from '@/lib/bot-hosts'
import { readLiveBotHostIds, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../shared/bot-types'
import { useTranslate } from '@/i18n/use-translate'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { botClientMentionToken, botMentionToken } from '../../../../shared/bots/bot-mention-context'
import {
  usePairedServerClientHosts,
  usePairedServerOutboundHosts
} from './use-paired-server-client-mentions'
import {
  NativeChatBotChatTitleContext,
  NativeChatMentionEveryoneContext,
  NativeChatMentionNamesContext
} from '../native-chat/native-chat-markdown-mentions'
import { useBotChatMentionTitle } from './BotChatMentionTitle'
import { useNativeChatTabOwnerWorktreeId } from '../native-chat/pane/ownership/use-native-chat-tab-owner'
import {
  NativeChatBotChatPickerContext,
  NativeChatBotChatRoomContext,
  NativeChatBotMentionTargetContext,
  type NativeChatBotChatRoom
} from '../native-chat/native-chat-room-context'
import { useBotChatPicker } from './use-bot-chat-picker'
import { NativeChatVisualOwnerContext } from '../native-chat/media/visuals/native-chat-visual-owner'
import { useBotForWorkspace } from './bot-workspace'
import { BotAvatar } from './BotAvatar'
import { refreshBotPurposes, useKnownBotPurposes } from './use-bot-purposes'
import { useBotMentionTargets } from './use-bot-mention-targets'
import { BotMentionHostBadge } from './BotMentionHostBadge'
import { useBotHostLabels } from './use-bot-host-label'
import { useAppStore } from '@/store'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { botMentionServer } from './bot-mention-server'

/** `@` lists the owner's bots above files, each with what it is for, sent as `[Bot: <name>](bot:<id>)`
 *  so the host tells the agent how to ask them; in a bot's own chat that bot comes first, for its other
 *  chats, where chats can be picked. A chat on this computer lists its paired servers' bots too, after
 *  its own, with the server's pill, named `(bot:<id>@<server>)`, which this computer reaches with
 *  `--on`; a server that is down dims its bots in place. A chat on a server lists that server's, then
 *  those of servers it is paired to outbound (named by its own server id for `--on`) and of each host
 *  here paired to it inbound (named by that host's installation id). Paused bots show but can't be picked. */
export function useBotChatComposerRoom(
  workspaceId: string | undefined,
  hostId: ExecutionHostId | null,
  /** Where the chat's host reads chat picks, its bot's own chats list under it. */
  selfChats = false
): NativeChatBotChatRoom | undefined {
  const t = useTranslate()
  const self = useBotForWorkspace(workspaceId ?? null, hostId ?? undefined)
  const bots = useBots(useBotsEnabled() && workspaceId !== undefined && hostId !== null)
  // On a paired server: the bots of every host here its agents can message list after its own.
  const clientHosts = usePairedServerClientHosts(hostId)
  const outboundServers = usePairedServerOutboundHosts(hostId)
  const listed = useMemo(() => {
    const here = bots.filter((bot) => bot.hostId === hostId)
    const own = self ? here.find((bot) => isSameBot(bot, self)) : undefined
    const others = here.filter((bot) => bot !== own)
    const first = [...(own && selfChats ? [own] : []), ...others]
    if (hostId === LOCAL_EXECUTION_HOST_ID) {
      return [...first, ...bots.filter(isOnPairedServer)]
    }
    return clientHosts.size > 0 || outboundServers.size > 0
      ? [
          ...first,
          ...bots.filter((bot) => clientHosts.has(bot.hostId) || outboundServers.has(bot.hostId))
        ]
      : first
  }, [bots, self, hostId, selfChats, clientHosts, outboundServers])
  const live = useSyncExternalStore(subscribeToBotChanges, readLiveBotHostIds, readLiveBotHostIds)
  const hostLabels = useBotHostLabels(
    listed.flatMap((bot) => (bot.hostId === hostId ? [] : [bot.hostId]))
  )
  // Badges are relative to the chat's computer, so this window's own agents take its name too.
  const localLabel = useAppStore((state) =>
    selectExecutionHostDisplayLabel(state, LOCAL_EXECUTION_HOST_ID, { t })
  )
  // What each is for is read once for every chat, and only when someone opens `@`.
  const purposes = useKnownBotPurposes()
  return useMemo(() => {
    if (listed.length === 0) {
      return undefined
    }
    return {
      withFiles: true,
      opened: refreshBotPurposes,
      mentions: listed.map((bot) => {
        const own = self !== null && isSameBot(bot, self)
        const detail = own ? undefined : purposes.get(botRefKey(bot))
        const elsewhere = bot.hostId !== hostId
        return {
          name: bot.name,
          // Keyed by bot and computer, so same-named bots on two computers both list.
          key: botRefKey(bot),
          id: bot.id,
          recentKey: botRefKey(bot),
          icon: <BotAvatar bot={bot} className="size-5 shrink-0" />,
          ...(detail ? { detail } : {}),
          ...(elsewhere
            ? {
                host: (
                  <BotMentionHostBadge
                    label={
                      bot.hostId === LOCAL_EXECUTION_HOST_ID
                        ? localLabel
                        : hostLabels.get(bot.hostId)
                    }
                    inline
                    offline={!live.includes(bot.hostId)}
                  />
                )
              }
            : {}),
          ...(elsewhere && !live.includes(bot.hostId) ? { dimmed: true as const } : {}),
          ...(own ? { note: t('bots.chat.mentionOwnChats', 'Your other chats') } : {}),
          ...(bot.paused ? { unavailable: t('bots.chat.mentionPaused', 'Paused') } : {})
        }
      }),
      // Every chat, a bot's own too, names a picked bot by id, so one rule covers them all.
      token: (value: string) => {
        const bot = listed.find((entry) => botRefKey(entry) === value)
        if (!bot) {
          return undefined
        }
        if (bot.hostId === hostId) {
          return botMentionToken(bot)
        }
        // Prefer direct outbound `--on` over inbound `--on-client` when paired both ways.
        const outboundServer = outboundServers.get(bot.hostId)
        if (outboundServer) {
          return botMentionToken(bot, undefined, outboundServer)
        }
        // Names the agent so the server's agent can address it; delivery follows the server's switch.
        const clientInstallation = clientHosts.get(bot.hostId)
        if (clientInstallation) {
          return botClientMentionToken(bot, clientInstallation)
        }
        return hostId === LOCAL_EXECUTION_HOST_ID
          ? botMentionToken(bot, undefined, botMentionServer(bot.hostId) ?? undefined)
          : undefined
      },
      placeholder: t('bots.chat.mentionPlaceholder', 'Ask anything, @ or /')
    }
  }, [
    listed,
    purposes,
    self,
    hostId,
    live,
    hostLabels,
    localLabel,
    t,
    clientHosts,
    outboundServers
  ])
}

const isOnPairedServer = (bot: Bot): boolean => botMentionServer(bot.hostId) !== null

/** `@` lists the owner's bots, which render as chips, as in a group room. */
export function BotChatRoom({
  tabId,
  sessionId,
  children
}: {
  tabId: string
  /** The chat's session, as which its bots' chats are read (the chat itself is never listed). */
  sessionId?: string
  children: ReactNode
}): React.JSX.Element {
  const workspaceId = useNativeChatTabOwnerWorktreeId(tabId)
  // The visual owner names the host the chat's agent runs on; only that host's bots can be asked.
  const target = useContext(NativeChatVisualOwnerContext)?.target
  const hostId = target ? getRuntimeTargetHostId(target) : null
  return (
    <BotWorkspaceChatRoom
      workspaceId={workspaceId ?? undefined}
      hostId={hostId}
      sessionId={sessionId ?? null}
    >
      {children}
    </BotWorkspaceChatRoom>
  )
}

/** A bot's chat's `@` room for what writes to that chat from outside it, such as an item's comment
 *  box: the bot's workspace and host stand in for the chat tab's. */
export function BotWorkspaceChatRoom({
  workspaceId,
  hostId,
  sessionId,
  children
}: {
  workspaceId: string | undefined
  hostId: ExecutionHostId | null
  /** The chat's session, as which its bots' chats are read; null reads them as the owner. */
  sessionId: string | null
  children: ReactNode
}): React.JSX.Element {
  const self = useBotForWorkspace(workspaceId ?? null, hostId ?? undefined)
  const bots = useBots(useBotsEnabled() && hostId !== null)
  const hostBots = useMemo(() => bots.filter((bot) => bot.hostId === hostId), [bots, hostId])
  const ownBot = (self && hostBots.find((bot) => isSameBot(bot, self))) || null
  const picker = useBotChatPicker(hostId, hostBots, ownBot, sessionId)
  const room = useBotChatComposerRoom(workspaceId ?? undefined, hostId, picker.selfId !== null)
  // Bots a draft names show as they are now, room or not: deleted, paused or renamed.
  const mentionTargets = useBotMentionTargets(hostId)
  const chatTitle = useBotChatMentionTitle(hostId)
  // Keyed by the names so transcript markdown keeps its extension across polls.
  const key = room?.mentions.map((mention) => mention.name).join('\n') ?? ''
  const names = useMemo(() => (key ? key.split('\n') : null), [key])
  // No group here, so `@everyone` is plain text.
  return (
    <NativeChatMentionEveryoneContext.Provider value={false}>
      <NativeChatMentionNamesContext.Provider value={names}>
        <NativeChatBotChatRoomContext.Provider value={room}>
          <NativeChatBotMentionTargetContext.Provider value={mentionTargets}>
            <NativeChatBotChatPickerContext.Provider value={picker}>
              <NativeChatBotChatTitleContext.Provider value={chatTitle}>
                {children}
              </NativeChatBotChatTitleContext.Provider>
            </NativeChatBotChatPickerContext.Provider>
          </NativeChatBotMentionTargetContext.Provider>
        </NativeChatBotChatRoomContext.Provider>
      </NativeChatMentionNamesContext.Provider>
    </NativeChatMentionEveryoneContext.Provider>
  )
}
