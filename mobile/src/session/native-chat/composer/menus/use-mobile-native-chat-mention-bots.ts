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
import { useListedHostBots } from '../../../../bots/host-bot-store'
import { botChatsRead } from '../../../../bots/host-bots-operations'
import { botListSource, readHostBots } from '../../../../bots/host-bots-read'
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
  server?: string
  client?: string
  hostLabel?: string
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
  /** `@` opened or closed: only an open menu requests the list and purposes. */
  opened: (open: boolean) => void
}

const EMPTY_READS: ReadonlyMap<string, MentionBotChats> = new Map()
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
  const source = useMemo(
    () => (client && listsBots ? botListSource(client) : undefined),
    [client, listsBots]
  )
  const listing = useListedHostBots(listsBots ? hostKey : null, source)
  const [reads, setReads] = useState(EMPTY_READS)
  const latest = useRef<Map<string, number> | null>(null)
  const requestSeq = useRef(0)
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  const [warmedKey, setWarmedKey] = useState<string | null>(null)
  const [activeDone, setActiveDone] = useState('')
  const opened = useCallback(
    (next: boolean) => {
      setOpen(next)
      if (next && hostKey) {
        setWarmedKey(hostKey)
      }
    },
    [hostKey]
  )
  const run = open && listsBots && !listing && client && hostKey ? `${hostKey}\0${source}` : ''
  if (!run && activeDone) {
    setActiveDone('')
  }
  const warmed = listsBots && hostKey !== null && (open || warmedKey === hostKey)
  const purposes = useBotPurposes(
    client,
    target?.pairedHostId,
    target?.executionHost,
    open && listsBots && !!listing?.length
  )
  const crossHostBots = useMobilePairedServerMentions({
    open,
    warmed,
    enabled: listsBots,
    client,
    hostKey,
    pairedHostId: target?.pairedHostId ?? null,
    executionHost: target?.executionHost,
    reserveSlot: run !== '' && activeDone !== run
  })

  // Drop stale chat reads when switching hosts or clients.
  useEffect(() => {
    if (!latest.current) {
      return
    }
    latest.current = null
    setReads((cur) => (cur.size === 0 ? cur : EMPTY_READS))
  }, [client, hostKey, listsBots])

  const activeBots = useMemo(() => {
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
  }, [listing, hostKey, selfId, chatPicks, purposes, t])

  const bots = useMemo(() => {
    if (crossHostBots.length === 0) {
      return activeBots
    }
    return activeBots.length === 0 ? crossHostBots : [...activeBots, ...crossHostBots]
  }, [activeBots, crossHostBots])

  // `@` lists what the shared store holds; a chat opened before any screen read the host's bots reads them once.
  useEffect(() => {
    if (run && client && hostKey) {
      let wanted = true
      void readHostBots(client, hostKey, undefined, () => wanted).then((r) => {
        if (wanted && r.kind !== 'bots') {
          setActiveDone(run)
        }
      })
      return () => {
        wanted = false
      }
    }
  }, [run, client, hostKey])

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
      latest.current ??= new Map()
      latest.current.set(botKey, asked)
      const key = readKey(callerSessionId, botKey)
      const settle = (read: MentionBotChats) => {
        if (latest.current?.get(botKey) === asked) {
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
            opened
          }
        : undefined,
    [listsBots, bots, chatPicks, reads, readChats, callerSessionId, opened]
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
