// `@` in a chat lists the chat's host's bots, as the desktop's does, and one level down a bot's chats.
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ExecutionHostId } from '../../../../../../src/shared/execution-host/execution-host'
import {
  BOTS_CHAT_MENTIONS_RUNTIME_CAPABILITY,
  BOTS_MOBILE_RUNTIME_CAPABILITY
} from '../../../../../../src/shared/bot-runtime-capabilities'
import type { BotChatRow } from '../../../../../../src/shared/bots/bot-chat-row'
import { botMentionOffersChat } from '../../../../../../src/shared/bots/bot-mention-context'
import { botTemplateText } from '../../../../../../src/shared/bots/bot-template-text'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useHostBotsEntry } from '../../../../bots/host-bot-store'
import { botChatsRead } from '../../../../bots/host-bots-operations'
import { readHostBots } from '../../../../bots/host-bots-read'
import {
  mobileBotAvatarSource,
  type MobileBotAvatarSource
} from '../../../../bots/host-bot-row-facts'
import { readHostMethodReply } from '../../../../host-screen/sidebar-feed/host-sidebar-feed-operations'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import { useBotPurposes } from '../../../../bots/use-bot-purposes'
import { useMobilePairedServerMentions } from '../../../../bots/use-mobile-paired-server-mentions'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useMobileBotCardHost } from '../../transcript/bot-cards/mobile-bot-card-host'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'

export const mentionBotKey = (hostKey: string, botId: string): string => `${hostKey}\0${botId}`

export type MentionBotTarget = {
  client: RpcClient | null
  hostKey: string
  pairedHostId: string
  executionHost?: ExecutionHostId
  selfBotId?: string | null
  callerSessionId?: string
}

export type MentionBot = {
  /** Composite `${hostKey}\0${bot.id}` key for React keys, lookup, drill, and recency. */
  key: string
  id: string
  name: string
  avatar: MobileBotAvatarSource
  paused: boolean
  /** The bot whose chat this is: its row lists its other chats. */
  own: boolean
  /** What it is for, from its SOUL.md; never for the chat's own bot. */
  purpose?: string
  /** Paired server environment id when this bot runs on a relayed server. */
  server?: string
  /** Paired computer installation id when this bot runs on a client paired to this server. */
  client?: string
  /** Display name of the other computer this bot runs on; absent for the active host. */
  hostLabel?: string
  /** True when the other computer this bot runs on is currently offline. */
  hostOffline?: boolean
}

export type MentionBotChats =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; chats: readonly BotChatRow[] }

export type MentionBots = {
  bots: readonly MentionBot[]
  /** The host takes a picked chat, so each bot's row offers its chats. */
  chatPicks: boolean
  chats: (botKey: string) => MentionBotChats | undefined
  readChats: (botKey: string) => void
  /** `@` opened or closed: each open reads what the bots are for again, as the desktop's does. */
  opened: (open: boolean) => void
}

const NO_BOTS: readonly MentionBot[] = []

export function useMobileNativeChatMentionBots(
  enabled: boolean,
  explicitTarget?: MentionBotTarget | null
): MentionBots | undefined {
  const host = useMobileBotCardHost()
  const identity = useContext(MobileNativeChatBotIdentityContext)
  const target =
    explicitTarget !== undefined
      ? explicitTarget
      : host
        ? {
            client: host.client,
            hostKey: host.hostKey,
            pairedHostId: host.pairedHostId,
            executionHost: host.executionHost,
            selfBotId: identity?.botId ?? null,
            callerSessionId: identity?.sessionId
          }
        : null
  const listsBots = useRouteCapability(BOTS_MOBILE_RUNTIME_CAPABILITY) && enabled && target !== null
  const chatPicks = useRouteCapability(BOTS_CHAT_MENTIONS_RUNTIME_CAPABILITY)
  const client = target?.client ?? null
  const hostKey = target?.hostKey ?? null
  const selfId = target?.selfBotId ?? null
  const callerSessionId = target?.callerSessionId
  const listing = useHostBotsEntry(listsBots ? hostKey : null)?.bots ?? null
  const [reads, setReads] = useState<ReadonlyMap<string, MentionBotChats>>(new Map())
  const latest = useRef(new Map<string, number>())
  const requestSeq = useRef(0)
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  const purposes = useBotPurposes(open && listsBots ? client : null)
  const crossHostBots = useMobilePairedServerMentions({
    open,
    enabled: listsBots,
    client,
    hostKey,
    pairedHostId: target?.pairedHostId ?? null,
    executionHost: target?.executionHost
  })

  // Drop stale chat reads when switching hosts or clients.
  useEffect(() => {
    latest.current.clear()
    setReads(new Map())
  }, [client, hostKey])

  const bots = useMemo(() => {
    const active = (() => {
      if (!listing || !hostKey) {
        return NO_BOTS
      }
      const selfKey = selfId ? mentionBotKey(hostKey, selfId) : null
      const listed = listing.map((bot): MentionBot => {
        const key = mentionBotKey(hostKey, bot.id)
        const own = key === selfKey
        const saved = own ? undefined : purposes.get(bot.id)
        // A template's purpose is saved in English and reads in the UI language, as on the desktop.
        const purpose = saved ? botTemplateText(saved, t) : undefined
        return {
          key,
          id: bot.id,
          name: bot.name,
          avatar: mobileBotAvatarSource(bot),
          paused: bot.paused,
          own,
          ...(purpose ? { purpose } : {})
        }
      })
      // The chat's own bot leads, for its other chats, only where chats can be picked.
      const own = listed.filter((bot) => bot.own && chatPicks)
      return [...own, ...listed.filter((bot) => !bot.own)]
    })()
    if (crossHostBots.length === 0) {
      return active
    }
    return active.length === 0 ? crossHostBots : [...active, ...crossHostBots]
  }, [listing, hostKey, selfId, chatPicks, purposes, t, crossHostBots])

  // `@` lists what the shared store holds; a chat opened before any screen read the host's bots reads them once.
  const listed = listing !== null
  useEffect(() => {
    if (listsBots && !listed && client && hostKey) {
      void readHostBots(client, hostKey)
    }
  }, [listsBots, listed, client, hostKey])

  const readChats = useCallback(
    (botKey: string) => {
      if (!client || !hostKey) {
        return
      }
      const prefix = `${hostKey}\0`
      if (!botKey.startsWith(prefix)) {
        return
      }
      const botId = botKey.slice(prefix.length)
      // Only the latest read of a bot's chats lands; an older reply never replaces it.
      const asked = ++requestSeq.current
      latest.current.set(botKey, asked)
      const key = readKey(callerSessionId, botKey)
      const settle = (read: MentionBotChats) => {
        if (latest.current.get(botKey) === asked) {
          setReads((current) => new Map(current).set(key, read))
        }
      }
      // Rows already read stay while they are read again, so the list never blanks.
      if (reads.get(key)?.status !== 'ready') {
        settle({ status: 'loading' })
      }
      void botChatsRead
        .request(client, { botId, ...(callerSessionId ? { callerSessionId } : {}) })
        .then((reply) => {
          const read = readHostMethodReply(reply, botChatsRead.interpret)
          settle(
            read.kind === 'answered'
              ? { status: 'ready', chats: offeredChats(read.value.chats) }
              : { status: 'error' }
          )
        })
        .catch(() => settle({ status: 'error' }))
    },
    [client, hostKey, callerSessionId, reads]
  )

  return useMemo(
    () =>
      listsBots
        ? {
            bots,
            chatPicks,
            chats: (botKey: string) => reads.get(readKey(callerSessionId, botKey)),
            readChats,
            opened: setOpen
          }
        : undefined,
    [listsBots, bots, chatPicks, reads, readChats, callerSessionId]
  )
}

// A chat read as another chat (the composer moved to it) marks that one as itself, so each is kept apart.
const readKey = (callerSessionId: string | undefined, botKey: string) =>
  `${callerSessionId ?? ''}\n${botKey}`

/** The chats a pick can name now, the Home Chat first, then the newest. */
function offeredChats(rows: readonly BotChatRow[]): BotChatRow[] {
  return rows
    .filter(botMentionOffersChat)
    .sort((a, b) => Number(b.home) - Number(a.home) || b.lastActivityAt - a.lastActivityAt)
}
