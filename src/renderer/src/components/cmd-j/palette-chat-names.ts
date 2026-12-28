import { scheduleAfterInputQuiet } from '@/lib/window-activity/input-quiet-scheduler'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  structuredChatNameReadsSource,
  structuredChatShownName
} from '@/runtime/native-chat/naming/structured-chat-shown-name'
import { paletteChatId } from '@/lib/workspace/search/palette/palette-chat-id'
import {
  getStructuredAgentSessionStatusFeed,
  type StructuredAgentSessionStatusFeedOwner
} from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { shallow } from '@/store/shallow'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { foldDottedI } from '#shared/palette-match/normalized-text'
import { preparePaletteQuery, type PreparedPaletteQuery } from '#shared/palette-match/palette-query'

export type PaletteChat = {
  /** What opening it shows, as `paletteChatId`: the chat itself, or its group's room. */
  id: string
  hostId: ExecutionHostId
  sessionId: string
  workspaceId: string
  name: string
  agent?: string
  updatedAt: number
  /** The matching words, for a chat found by its messages, and the permit they came under. */
  excerpt?: string
  permit?: string
}
/** A group's room or thread, which its members' own chats open as. */
export type PaletteChatRoom = Omit<PaletteChat, 'sessionId' | 'updatedAt'> & {
  sessionIds: readonly string[]
}
/** By their id. */
export type PaletteChatRooms = ReadonlyMap<string, PaletteChatRoom>
type NamedChat = PaletteChat & { folded: string }
type Host = {
  hostId: ExecutionHostId
  feed: StructuredAgentSessionStatusFeedOwner
  chats: NamedChat[]
  /** Those of `chats` that `scope` lists where they are now; dropped by a new read or a move. */
  listable?: { scope: ReadonlySet<string>; chats: NamedChat[] }
  /** Something changed since `chats` was read. */
  old: boolean
  readAt: number
  /** What the feed held at that read, to tell a change made before this follows it. */
  readOf?: readonly unknown[]
  cancelRead?: () => void
  release?: () => void
}

const MIN_MS_BETWEEN_READS = 500
const SINGLE_SPACED_ASCII = /^(?: ?[!-~])*$/

/** Same folding as `preparePaletteQuery`, without the offsets only a drawn match needs. */
export function foldName(name: string): string {
  return SINGLE_SPACED_ASCII.test(name)
    ? name.toLowerCase()
    : foldDottedI(name.normalize('NFC').toLowerCase())
        .replaceAll('\u03c2', '\u03c3')
        .replace(/\s+/g, ' ')
}

/** A saved chat as its computer has it now; undefined while unnamed, or once it is gone. */
function readChat({ hostId, feed }: Host, sessionId: string): PaletteChat | undefined {
  const names = feed.getNamingSnapshot()
  const note = names.get(sessionId)
  const place = feed.getChatPlaces()?.byId.get(sessionId)
  if (!place || !note?.conversationName || isBotGroupMemberSession(sessionId)) {
    return undefined
  }
  const source = structuredChatNameReadsSource(note)
  const name = (source && structuredChatShownName(feed, sessionId)) || note.conversationName
  // An older fork of an unnamed chat shows only its agent's label, which is nobody's name.
  if (name !== note.conversationName && !names.get(source ?? '')?.conversationName) {
    return undefined
  }
  const { workspace, updatedAt } = place
  const id = paletteChatId(hostId, sessionId)
  return { id, hostId, sessionId, workspaceId: workspace.id, name, agent: note.agent, updatedAt }
}

function readRoom({ feed }: Host, { sessionIds, ...room }: PaletteChatRoom) {
  const byId = feed.getChatPlaces()?.byId
  const ages = sessionIds.map((sessionId) => byId?.get(sessionId)?.updatedAt ?? 0)
  const updatedAt = Math.max(...ages)
  return updatedAt > 0
    ? { ...room, sessionId: sessionIds[ages.indexOf(updatedAt)]!, updatedAt }
    : undefined
}

/** 0 the whole name, 1 its start, 2 all words anywhere, 3 no match. */
function nameTier(
  { normalized, tokens }: Extract<PreparedPaletteQuery, { state: 'ready' }>,
  folded: string
): number {
  if (!tokens.every((token) => folded.includes(token.text))) {
    return 3
  }
  return folded === normalized ? 0 : folded.startsWith(normalized) ? 1 : 2
}

const feedState = ({ feed }: Host): readonly unknown[] => {
  const places = feed.getChatPlaces()
  return [places, places?.byId.size, feed.getNamingRevision()]
}

/** Reads every name again: a pass is cheap, and nothing half-changed is ever kept. */
function readHost(host: Host): void {
  host.cancelRead?.()
  host.cancelRead = undefined
  host.old = false
  host.readAt = performance.now()
  host.readOf = feedState(host)
  host.listable = undefined
  host.chats = []
  for (const sessionId of host.feed.getChatPlaces()?.byId.keys() ?? []) {
    const chat = readChat(host, sessionId)
    if (chat) {
      host.chats.push({ ...chat, folded: foldName(chat.name) })
    }
  }
}

/** Settled once, so a key costs a chat no lookup of its place. */
function listableChats(host: Host, scope: ReadonlySet<string>): NamedChat[] {
  if (host.listable?.scope !== scope) {
    const places = host.feed.getChatPlaces()
    const allowed = new Map<string, boolean>()
    const chats = host.chats.filter(({ sessionId }) => {
      const workspaceId = places?.byId.get(sessionId)?.workspace.id
      if (!workspaceId) {
        return false
      }
      const inScope = allowed.get(workspaceId) ?? scope.has(paletteChatId(host.hostId, workspaceId))
      allowed.set(workspaceId, inScope)
      return inScope
    })
    // Until it is followed, nothing tells of a move.
    host.listable = host.release && { scope, chats }
    return chats
  }
  return host.listable.chats
}

/** One opening's saved chat names, from the feeds that already hold them. */
export function createPaletteChatNames() {
  const hosts = new Map<string, Host>()
  let notify = (): void => {}
  const hostFor = (hostId: ExecutionHostId): Host | undefined => {
    const target = structuredAgentSessionTargetForHost(hostId)
    if (target && !hosts.has(hostId)) {
      const feed = getStructuredAgentSessionStatusFeed(target)
      hosts.set(hostId, { hostId, feed, chats: [], old: true, readAt: -Infinity })
    }
    return hosts.get(hostId)
  }

  /** The best `limit` matches and how many there are: the whole name first, then its start, then all
   *  words anywhere, newest first in each. `scope` holds the workspaces that may list chats, and
   *  `listed` what other rows open, both as `paletteChatId`s. */
  const search = (
    query: string,
    hostIds: readonly ExecutionHostId[],
    rooms: PaletteChatRooms,
    scope: ReadonlySet<string>,
    listed: ReadonlySet<string>,
    limit: number
  ): { chats: PaletteChat[]; count: number } => {
    const prepared = preparePaletteQuery(query)
    const best: { tier: number; chat: PaletteChat }[] = []
    let count = 0
    if (prepared.state !== 'ready') {
      return { chats: [], count }
    }
    const isBefore = (tier: number, chat: PaletteChat, other: (typeof best)[number]): boolean =>
      tier < other.tier || (tier === other.tier && chat.updatedAt > other.chat.updatedAt)
    const add = (tier: number, chat: PaletteChat): void => {
      count += 1
      let at = best.length
      while (at > 0 && isBefore(tier, chat, best[at - 1]!)) {
        at -= 1
      }
      if (at < limit) {
        best.splice(at, 0, { tier, chat })
        best.length = Math.min(best.length, limit)
      }
    }
    for (const host of hostIds.flatMap((hostId) => hostFor(hostId) ?? [])) {
      if (host.old && performance.now() - host.readAt >= MIN_MS_BETWEEN_READS) {
        readHost(host)
      }
      for (const chat of listableChats(host, scope)) {
        const tier = nameTier(prepared, chat.folded)
        if (tier < 3 && !listed.has(chat.id)) {
          add(tier, chat)
        }
      }
      for (const room of rooms.values()) {
        const tier = room.hostId === host.hostId ? nameTier(prepared, foldName(room.name)) : 3
        const chat = tier < 3 && !listed.has(room.id) && readRoom(host, room)
        if (chat && scope.has(paletteChatId(host.hostId, room.workspaceId))) {
          add(tier, chat)
        }
      }
    }
    return { chats: best.map(({ chat }) => chat), count }
  }
  /** A listed chat as its computer has it now; undefined once the chat or its room is gone. */
  const find = (
    listed: PaletteChat,
    rooms: PaletteChatRooms
  ): (PaletteChat & { unnamed?: true }) | undefined => {
    const { id, hostId, sessionId, excerpt, permit } = listed
    const host = hosts.get(hostId)
    const room = rooms.get(id)
    const chat = host && (room ? readRoom(host, room) : readChat(host, sessionId))
    if (chat || !host || room || excerpt === undefined || isBotGroupMemberSession(sessionId)) {
      return chat && { ...chat, excerpt, permit }
    }
    // Found by its messages: it may have no name, or its computer may send none.
    const places = host.feed.getChatPlaces()
    const place = places?.byId.get(sessionId)
    return places && !place
      ? undefined
      : { ...listed, workspaceId: place?.workspace.id ?? listed.workspaceId, unnamed: true }
  }
  /** Which of `found`, by their messages, to list. One whose name matches too is left to its name. */
  const ofMessages = (
    query: string,
    found: readonly PaletteChat[],
    rooms: PaletteChatRooms,
    scope: ReadonlySet<string>,
    taken: ReadonlySet<string>
  ): PaletteChat[] => {
    const prepared = preparePaletteQuery(query)
    const chats = new Map<string, PaletteChat>()
    for (const hit of found) {
      const chat = find(hit, rooms)
      if (
        chat &&
        !taken.has(chat.id) &&
        !chats.has(chat.id) &&
        scope.has(paletteChatId(chat.hostId, chat.workspaceId)) &&
        (chat.unnamed ||
          prepared.state !== 'ready' ||
          nameTier(prepared, foldName(chat.name)) === 3)
      ) {
        chats.set(chat.id, chat)
      }
    }
    return [...chats.values()]
  }
  // Copied on every change, so its identity says when to search again.
  let names = { search, find, ofMessages }
  const changed = (): void => {
    names = { search, find, ofMessages }
    notify()
  }

  const follow = (host: Host): (() => void) => {
    /** Read by the next key, or once typing rests, so the last change is never missed. */
    const readSoon = (): void => {
      const delayMs = Math.max(0, host.readAt + MIN_MS_BETWEEN_READS - performance.now())
      host.old = true
      host.cancelRead ??= scheduleAfterInputQuiet(
        () => {
          readHost(host)
          changed()
        },
        { delayMs, quietMs: 100, idleTimeoutMs: 100, maxWaitMs: 1000 }
      )
    }
    const stop = host.feed.subscribeChatPlaces((change) => {
      readSoon()
      host.listable = undefined
      const byId = host.feed.getChatPlaces()?.byId
      if (!change || [...change].some((sessionId) => !byId?.has(sessionId))) {
        changed()
      }
    })
    // A search may have read it already, before this follows it.
    if (!shallow(host.readOf, feedState(host))) {
      readSoon()
    }
    const deactivate = host.feed.activate()
    return () => {
      host.cancelRead?.()
      stop()
      deactivate()
    }
  }
  return {
    getNames: () => names,
    subscribe: (listener: () => void) => {
      notify = listener
      return () => {
        notify = () => {}
      }
    },
    /** Follows exactly these computers; one let go is forgotten, the others are left alone. */
    followOnly: (hostIds: readonly ExecutionHostId[]): void => {
      for (const [id, host] of hosts) {
        if (!hostIds.includes(host.hostId)) {
          host.release?.()
          hosts.delete(id)
        }
      }
      for (const host of hostIds.flatMap((hostId) => hostFor(hostId) ?? [])) {
        host.release ??= follow(host)
      }
    }
  }
}
