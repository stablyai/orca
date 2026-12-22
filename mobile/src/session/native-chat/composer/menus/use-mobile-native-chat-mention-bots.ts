// `@` in a chat lists the chat's host's bots, as the desktop's does, and one level down a bot's chats.
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../src/shared/execution-host/execution-host'
import {
  BOTS_CHAT_MENTIONS_RUNTIME_CAPABILITY,
  BOTS_MOBILE_RUNTIME_CAPABILITY
} from '../../../../../../src/shared/bot-runtime-capabilities'
import type { BotChatRow } from '../../../../../../src/shared/bots/bot-chat-row'
import { botHostKey } from '../../../../../../src/shared/bots/bot-host-key'
import { botMentionOffersChat } from '../../../../../../src/shared/bots/bot-mention-context'
import {
  collidingBotMentionNames,
  createScopedBotLookup,
  orderActiveHostMentionBots
} from '../../../../../../src/shared/bots/bot-mention-targets'
import { botTemplateText } from '../../../../../../src/shared/bots/bot-template-text'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useListedHostBots } from '../../../../bots/host-bot-store'
import { botChatsRead } from '../../../../bots/host-bots-operations'
import { botClientId, botListSource, readHostBots } from '../../../../bots/host-bots-read'
import {
  mobileBotAvatarSource,
  type MobileBotAvatarSource
} from '../../../../bots/host-bot-row-facts'
import { useMobileCrossHostMentions } from '../../../../bots/use-mobile-cross-host-mentions'
import {
  botPurposesQuery,
  mobileMentionReadLimiter,
  readHostBotPurposesRaw,
  useBotPurposes
} from '../../../../bots/use-bot-purposes'
import { readHostMethodReply } from '../../../../host-screen/sidebar-feed/host-sidebar-feed-operations'
import { hostQueryOptions } from '../../../../query/host-query'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useMobileBotCardHost } from '../../transcript/bot-cards/mobile-bot-card-host'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'

export const mentionBotKey = botHostKey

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
  /** O(1) scoped lookup for mention pills by `(id, server?, client?)`. */
  findPillBot?: (id: string, server?: string, client?: string) => MentionBot | undefined
  /** Normalized bot names shared across two or more distinct hosts (O(1) lookup per pill). */
  collidingNames?: ReadonlySet<string>
}

const EMPTY_READS: ReadonlyMap<string, MentionBotChats> = new Map()
const NO_BOTS: readonly MentionBot[] = []
const EMPTY_COLLIDING_NAMES: ReadonlySet<string> = new Set()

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
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const pairedHostId = target?.pairedHostId
  const executionHost = target?.executionHost ?? LOCAL_EXECUTION_HOST_ID
  const purposes = useBotPurposes(
    client,
    pairedHostId,
    target?.executionHost,
    open && listsBots && !!listing?.length
  )

  // Drop stale chat reads when switching hosts or clients.
  useEffect(() => {
    if (!latest.current) {
      return
    }
    latest.current = null
    setReads((cur) => (cur.size === 0 ? cur : EMPTY_READS))
  }, [client, hostKey, listsBots])

  const localBots = useMemo(() => {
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
    return orderActiveHostMentionBots(listed, selfId, chatPicks)
  }, [listing, hostKey, selfId, chatPicks, purposes, t])

  const listed = listing !== undefined
  useEffect(() => {
    if (!open || !listsBots || listed || !client || !hostKey) {
      return
    }
    let wanted = true
    const run = async () => {
      const r = await readHostBots(client, hostKey, undefined, () => wanted)
      if (!wanted || !pairedHostId || r.kind !== 'bots' || !r.bots.length) {
        return
      }
      const k = { exec: executionHost }
      const pOpt = { clientId: botClientId(client) }
      const o = hostQueryOptions(botPurposesQuery, client, pairedHostId, k, pOpt)
      if (!queryClient.isFetching({ queryKey: o.queryKey, exact: true })) {
        await queryClient
          .prefetchQuery({ ...o, queryFn: () => readHostBotPurposesRaw(client) })
          .catch(() => {})
      }
    }
    void mobileMentionReadLimiter.run(run, { priority: true, wanted: () => wanted })
    return () => void (wanted = false)
  }, [open, listsBots, listed, client, hostKey, pairedHostId, executionHost, queryClient])
  const remote = useMobileCrossHostMentions({
    open: open && listsBots,
    enabled: listsBots,
    client,
    hostKey,
    pairedHostId: pairedHostId ?? null,
    executionHost,
    t
  })
  const bots = useMemo(
    () => (remote.bots.length ? [...localBots, ...remote.bots] : localBots),
    [localBots, remote.bots]
  )
  const findPillBot = useMemo(
    () => createScopedBotLookup(new Map(localBots.map((bot) => [bot.id, bot])), remote.slices),
    [localBots, remote.slices]
  )
  const remoteRoster = remote.roster
  const remoteBotsFallback = remoteRoster ? undefined : remote.bots
  const collidingNames = useMemo(() => {
    const hasRemote = remoteRoster ? remoteRoster.length > 0 : Boolean(remoteBotsFallback?.length)
    if (!hasRemote) {
      return EMPTY_COLLIDING_NAMES
    }
    const activeHostKey = hostKey ?? ''
    const entries: { name: string; hostKey: string }[] = []
    if (listing) {
      for (const bot of listing) {
        entries.push({ name: bot.name, hostKey: activeHostKey })
      }
    }
    if (remoteRoster) {
      for (const host of remoteRoster) {
        for (const bot of host.bots) {
          entries.push({ name: bot.name, hostKey: host.hostKey })
        }
      }
    } else if (remoteBotsFallback) {
      for (const bot of remoteBotsFallback) {
        const sep = bot.key.indexOf('\0')
        entries.push({
          name: bot.name,
          hostKey: sep !== -1 ? bot.key.slice(0, sep) : (bot.server ?? bot.client ?? '')
        })
      }
    }
    return collidingBotMentionNames(entries)
  }, [listing, hostKey, remoteRoster, remoteBotsFallback])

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
            opened: setOpen,
            findPillBot,
            collidingNames
          }
        : undefined,
    [listsBots, bots, chatPicks, reads, readChats, callerSessionId, findPillBot, collidingNames]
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
