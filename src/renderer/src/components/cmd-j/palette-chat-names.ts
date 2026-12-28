import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  structuredChatNameReadsSource,
  structuredChatShownName
} from '@/runtime/native-chat/naming/structured-chat-shown-name'
import {
  getStructuredAgentSessionStatusFeed,
  type StructuredAgentSessionStatusFeedOwner
} from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { AgentSessionConversationName } from '#shared/agent-session/agent-session-wire'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { foldDottedI } from '#shared/palette-match/normalized-text'
import { preparePaletteQuery } from '#shared/palette-match/palette-query'

/** Neither part holds a line break. */
export const paletteChatId = (hostId: ExecutionHostId, id: string): string => `${hostId}\n${id}`

/** A group's room or thread, which its members' own chats open as. */
export type PaletteChatRoom = {
  hostId: ExecutionHostId
  roomId: string
  sessionIds: readonly string[]
  workspaceId: string
  name: string
}
export type PaletteChat = {
  hostId: ExecutionHostId
  sessionId: string
  /** What opening it shows: the chat itself, or its room. */
  opensId: string
  workspaceId: string
  name: string
  /** Absent for a room. */
  note?: AgentSessionConversationName
  updatedAt: number
}
type NamedChat = Omit<PaletteChat, 'workspaceId'> & { folded: string }
type Host = {
  hostId: ExecutionHostId
  feed: StructuredAgentSessionStatusFeedOwner
  chats: Map<string, NamedChat>
  forksBySource: Map<string, Set<string>>
  /** The one pass over its chats, in slices so typing goes first; the first search takes the rest. */
  unread?: Iterator<string>
  ready?: boolean
}

const SINGLE_SPACED_ASCII = /^(?: ?[!-~])*$/

/** Same folding as `preparePaletteQuery`, without the offsets only a drawn match needs. */
function foldName(name: string): string {
  return SINGLE_SPACED_ASCII.test(name)
    ? name.toLowerCase()
    : foldDottedI(name.normalize('NFC').toLowerCase())
        .replaceAll('\u03c2', '\u03c3')
        .replace(/\s+/g, ' ')
}

const placeOf = ({ feed }: Host, sessionId: string) => feed.getChatPlaces()?.byId.get(sessionId)

/** The feed keeps a chat's note until its naming changes, so an unchanged one is never read again. */
function readName(host: Host, sessionId: string, sourceChanged = false): void {
  const { hostId, chats, feed, forksBySource } = host
  const names = feed.getNamingSnapshot()
  const note = names.get(sessionId)
  const held = chats.get(sessionId)
  const place = placeOf(host, sessionId)
  if (!place || (held?.note === note && !sourceChanged)) {
    return
  }
  if (held) {
    chats.delete(sessionId)
  }
  if (note?.conversationName && !isBotGroupMemberSession(sessionId)) {
    const source = structuredChatNameReadsSource(note)
    const saved = note.conversationName.trim()
    // Only an older fork can be shown under another name than its saved one.
    const name = source ? (structuredChatShownName(feed, sessionId)?.trim() ?? '') : saved
    if (source) {
      forksBySource.set(source, (forksBySource.get(source) ?? new Set()).add(sessionId))
    }
    // An older fork of an unnamed chat shows only its agent's label, which is nobody's name.
    if (name === saved || names.get(source ?? '')?.conversationName) {
      // Its age as of this opening, so a chat that is working never changes place.
      const updatedAt = held?.updatedAt ?? place.updatedAt
      const folded = foldName(name)
      chats.set(sessionId, { hostId, sessionId, opensId: sessionId, name, folded, note, updatedAt })
    }
  }
  if (held || host.ready) {
    forksBySource.get(sessionId)?.forEach((forkId) => readName(host, forkId, true))
  }
}

function readMore(host: Host, limit: number): void {
  for (let left = limit; left > 0 && host.unread; left -= 1) {
    const next = host.unread.next()
    if (next.done) {
      host.unread = undefined
      host.ready = true
    } else {
      readName(host, next.value)
    }
  }
}

function roomChat(host: Host, room: PaletteChatRoom): PaletteChat | undefined {
  const { hostId, roomId: opensId, workspaceId, name } = room
  let newest: PaletteChat | undefined
  for (const sessionId of room.sessionIds) {
    const updatedAt = placeOf(host, sessionId)?.updatedAt ?? 0
    if (updatedAt > (newest?.updatedAt ?? 0)) {
      newest = { hostId, sessionId, opensId, workspaceId, name, updatedAt }
    }
  }
  return newest
}

/** One opening's saved chat names, read once per computer from the feeds that already hold them. */
export function createPaletteChatNames() {
  const hosts = new Map<string, Host>()
  const releases = new Map<ExecutionHostId, () => void>()
  const listeners = new Set<() => void>()
  let searched = false

  const hostFor = (hostId: ExecutionHostId): Host | undefined => {
    const target = structuredAgentSessionTargetForHost(hostId)
    if (target && !hosts.has(hostId)) {
      const feed = getStructuredAgentSessionStatusFeed(target)
      const unread = feed.getChatPlaces()?.byId.keys()
      hosts.set(hostId, { hostId, feed, chats: new Map(), forksBySource: new Map(), unread })
    }
    return hosts.get(hostId)
  }
  /** The best `limit` matches and how many there are: the whole name first, then its start, then all
   *  words anywhere, newest first in each. `scope` holds the workspaces that may list chats and
   *  `listed` what other rows open, both as `paletteChatId`s. */
  const search = (
    query: string,
    from: {
      hostIds: readonly ExecutionHostId[]
      rooms: readonly PaletteChatRoom[]
      scope: ReadonlySet<string>
      listed: ReadonlySet<string>
    },
    limit: number
  ): { chats: PaletteChat[]; count: number } => {
    const prepared = preparePaletteQuery(query)
    const best: { tier: number; chat: PaletteChat }[] = []
    let count = 0
    if (prepared.state !== 'ready') {
      return { chats: [], count }
    }
    searched = true
    const { normalized, tokens } = prepared
    const tierOf = (folded: string): number => {
      if (!tokens.every((token) => folded.includes(token.text))) {
        return 3
      }
      return folded === normalized ? 0 : folded.startsWith(normalized) ? 1 : 2
    }
    for (const hostId of from.hostIds) {
      const host = hostFor(hostId)
      const places = host?.feed.getChatPlaces()
      if (!host || !places) {
        continue
      }
      if (!host.ready) {
        readMore(host, Infinity)
        host.ready = true
      }
      const onHost = (ids: ReadonlySet<string>) =>
        new Set([...ids].flatMap((id) => (id.startsWith(`${hostId}\n`) ? [id.split('\n')[1]] : [])))
      const scope = onHost(from.scope)
      const listed = onHost(from.listed)
      const add = (tier: number, chat: Omit<PaletteChat, 'workspaceId'>, workspaceId?: string) => {
        if (!workspaceId || !scope.has(workspaceId) || listed.has(chat.opensId)) {
          return
        }
        count += 1
        const at = best.findLastIndex(
          (other) =>
            other.tier < tier || (other.tier === tier && other.chat.updatedAt >= chat.updatedAt)
        )
        if (at + 1 < limit) {
          best.splice(at + 1, 0, { tier, chat: { ...chat, workspaceId } })
          best.length = Math.min(best.length, limit)
        }
      }
      for (const chat of host.chats.values()) {
        const tier = tierOf(chat.folded)
        if (tier < 3) {
          add(tier, chat, places.byId.get(chat.sessionId)?.workspace.id)
        }
      }
      for (const room of from.rooms) {
        const tier = room.hostId === hostId ? tierOf(foldName(room.name)) : 3
        const chat = tier < 3 && roomChat(host, room)
        if (chat) {
          add(tier, chat, chat.workspaceId)
        }
      }
    }
    return { chats: best.map(({ chat }) => chat), count }
  }
  /** What `id` opens as its computer has it now; undefined once the chat or its room is gone. */
  const find = (id: string, rooms: readonly PaletteChatRoom[]): PaletteChat | undefined => {
    const [hostId = '', opensId = ''] = id.split('\n')
    const host = hosts.get(hostId)
    const room = rooms.find((other) => other.hostId === hostId && other.roomId === opensId)
    const chat = host?.chats.get(opensId)
    const workspaceId = host && placeOf(host, opensId)?.workspace.id
    return host && room
      ? roomChat(host, room)
      : chat && workspaceId
        ? { ...chat, workspaceId }
        : undefined
  }
  // Copied on every change, so its identity says when to search again.
  let names = { search, find }

  const hold = (host: Host): (() => void) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const changed = (): void => {
      names = { search, find }
      // Until something is typed no row depends on the names.
      if (searched) {
        listeners.forEach((listener) => listener())
      }
    }
    const read = (): void => {
      readMore(host, 1000)
      if (host.unread) {
        timer = setTimeout(read, 0)
      } else {
        changed()
      }
    }
    const stop = host.feed.subscribeChatPlaces((change) => {
      if (change) {
        change.forEach((sessionId) => readName(host, sessionId))
      } else {
        host.unread = host.feed.getChatPlaces()?.byId.keys()
        clearTimeout(timer)
        timer = setTimeout(read, 0)
      }
      changed()
    })
    timer = setTimeout(read, 0)
    const release = host.feed.activate()
    return () => {
      clearTimeout(timer)
      stop()
      release()
    }
  }
  return {
    getNames: () => names,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    /** Follows exactly these computers; the ones already followed are left alone. */
    follow: (hostIds: readonly ExecutionHostId[]): void => {
      for (const [hostId, release] of releases) {
        if (!hostIds.includes(hostId)) {
          release()
          releases.delete(hostId)
        }
      }
      for (const hostId of hostIds) {
        const host = releases.has(hostId) ? undefined : hostFor(hostId)
        if (host) {
          releases.set(hostId, hold(host))
        }
      }
    }
  }
}
