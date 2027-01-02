import { useContext, useMemo, type ReactNode } from 'react'
import { botRefKey, isSameBot } from '@/lib/bot-hosts'
import { useLiveBotHostIds } from '@/lib/bot-host-views'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { useTranslate } from '@/i18n/use-translate'
import { useBots, useBotsEnabled, useHostBots } from '@/lib/bot-catalog'
import {
  crossHostBotMentionToken,
  deriveBotMentionHostBadge,
  orderActiveHostMentionBots,
  resolveCrossHostBotMentionTarget,
  selectRemoteMentionBots
} from '#shared/bots/chats/bot-mention-targets'
import {
  refreshUnresolvedPairedServerHosts,
  usePairedServerClientHosts,
  usePairedServerOutboundHosts
} from '../hosts/use-paired-server-client-mentions'
import {
  NativeChatBotChatTitleContext,
  NativeChatMentionEveryoneContext,
  NativeChatMentionNamesContext
} from '../../native-chat/native-chat-markdown-mentions'
import { useBotChatMentionTitle } from './BotChatMentionTitle'
import { useNativeChatTabOwnerWorktreeId } from '@/lib/agent-session/tab-identity/use-native-chat-tab-owner'
import {
  NativeChatBotChatPickerContext,
  NativeChatBotChatRoomContext,
  NativeChatBotMentionTargetContext,
  type NativeChatBotChatRoom
} from '../../native-chat/native-chat-room-context'
import { useBotChatPicker } from './use-bot-chat-picker'
import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { useBotForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { BotAvatar } from '../avatars/BotAvatar'
import { refreshBotPurposes, useKnownBotPurposes } from '../create/use-bot-purposes'
import { useBotMentionTargets } from './use-bot-mention-targets'
import { BotMentionHostBadge } from '../hosts/BotMentionHostBadge'
import { useBotHostLabels } from '../hosts/use-bot-host-label'
import { isRelayedWslBotHost } from '../groups/bot-group-members-dialog-roster'
import { useAppStore } from '@/store'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'

/** `@` lists the owner's bots above files, each with what it is for, sent as `[Bot: <name>](bot:<id>)`
 *  so the host tells the agent how to ask them; in a bot's own chat that bot comes first, for its other
 *  chats, where chats can be picked. A chat on this computer lists its paired servers' bots too, after
 *  its own, with the server's pill, named `(bot:<id>@<encoded server>)`, which this computer reaches with
 *  `--on`; a server that is down dims its bots in place. A chat on a server lists that server's, then
 *  those of each host here paired to it inbound (named by installation id) and of servers it is paired to
 *  outbound (named by its own server id for `--on`). Paused bots, and bots this computer can't message,
 *  show but can't be picked. */
function useBotChatComposerRoomState(
  workspaceId: string | undefined,
  hostId: ExecutionHostId | null,
  selfChats = false
): {
  room: NativeChatBotChatRoom | undefined
  hostLabels: ReadonlyMap<ExecutionHostId, string>
  localLabel: string
} {
  const t = useTranslate()
  const self = useBotForWorkspace(workspaceId ?? null, hostId ?? undefined)
  const bots = useBots(useBotsEnabled() && hostId !== null, 'roster')
  // On a paired server: the bots of every host here its agents can message list after its own.
  const clientHosts = usePairedServerClientHosts(hostId)
  const outboundServers = usePairedServerOutboundHosts(hostId, { requireVerifiedInbound: true })
  const listed = useMemo(() => {
    const here = bots.filter((bot) => bot.hostId === hostId)
    const first = orderActiveHostMentionBots(
      here,
      self && self.hostId === hostId ? self.id : null,
      selfChats
    )
    const remote = selectRemoteMentionBots({
      bots,
      activeHost: hostId,
      localHostId: LOCAL_EXECUTION_HOST_ID,
      clientHosts,
      outboundServers
    })
    return remote.length > 0 ? [...first, ...remote] : first
  }, [bots, self, hostId, selfChats, clientHosts, outboundServers])
  const otherHosts = listed.flatMap((bot) => (bot.hostId === hostId ? [] : [bot.hostId]))
  const live = useLiveBotHostIds(otherHosts.length > 0)
  const hostLabels = useBotHostLabels(otherHosts)
  // Badges are relative to the chat's computer, so this window's own agents take its name too.
  const localLabel = useAppStore((state) =>
    selectExecutionHostDisplayLabel(state, LOCAL_EXECUTION_HOST_ID, { t })
  )
  // What each is for is read once for every chat, and only when someone opens `@`.
  const purposes = useKnownBotPurposes()
  const room = useMemo<NativeChatBotChatRoom | undefined>(() => {
    if (listed.length === 0) {
      return undefined
    }
    return {
      withFiles: true,
      opened: () => {
        void refreshBotPurposes()
        if (hostId && hostId !== LOCAL_EXECUTION_HOST_ID) {
          refreshUnresolvedPairedServerHosts()
        }
      },
      mentions: listed.map((bot) => {
        const own = self !== null && isSameBot(bot, self)
        const detail = own ? undefined : purposes.get(botRefKey(bot))
        const elsewhere = bot.hostId !== hostId
        const hostOffline = elsewhere && !live.includes(bot.hostId)
        const hostBadge = deriveBotMentionHostBadge({
          isRemoteHost: elsewhere,
          hostLabel:
            bot.hostId === LOCAL_EXECUTION_HOST_ID ? localLabel : hostLabels.get(bot.hostId),
          hostOffline
        })
        return {
          name: bot.name,
          // Keyed by bot and computer, so same-named bots on two computers both list.
          key: botRefKey(bot),
          id: bot.id,
          recentKey: botRefKey(bot),
          icon: <BotAvatar bot={bot} className="size-5 shrink-0" />,
          ...(detail ? { detail } : {}),
          ...(hostBadge
            ? {
                host: (
                  <BotMentionHostBadge label={hostBadge.label} inline offline={hostBadge.offline} />
                )
              }
            : {}),
          ...(hostOffline ? { dimmed: true as const } : {}),
          ...(own ? { note: t('bots.chat.mentionOwnChats', 'Your other chats') } : {}),
          // Agent mail can't reach a paired computer's WSL host, so its agent would never be told.
          ...(bot.paused
            ? { unavailable: t('bots.chat.mentionPaused', 'Paused') }
            : elsewhere && !clientHosts.has(bot.hostId) && isRelayedWslBotHost(bot.hostId)
              ? { unavailable: t('bots.chat.mentionUnreachable', 'Unreachable') }
              : {})
        }
      }),
      // Every chat, a bot's own too, names a picked bot by id, so one rule covers them all.
      token: (value: string) => {
        const bot = listed.find((entry) => botRefKey(entry) === value)
        if (!bot) {
          return undefined
        }
        const target = resolveCrossHostBotMentionTarget({
          activeHost: hostId,
          localHostId: LOCAL_EXECUTION_HOST_ID,
          targetHostId: bot.hostId,
          clientHosts,
          outboundServers
        })
        return target ? crossHostBotMentionToken(bot, target) : undefined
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
  return { room, hostLabels, localLabel }
}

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

/** The host supplies the bot roster even before a new chat has a workspace or session. */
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
  const hostBots = useHostBots(
    hostId ?? LOCAL_EXECUTION_HOST_ID,
    useBotsEnabled() && hostId !== null
  )
  const ownBot = (self && hostBots.find((bot) => isSameBot(bot, self))) || null
  const picker = useBotChatPicker(hostId, hostBots, ownBot, sessionId)
  const { room, hostLabels, localLabel } = useBotChatComposerRoomState(
    workspaceId ?? undefined,
    hostId,
    picker.selfId !== null
  )
  // Bots a draft names show as they are now, room or not: deleted, paused or renamed.
  const mentionTargets = useBotMentionTargets(hostId, { hostLabels, localLabel })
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
