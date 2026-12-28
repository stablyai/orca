import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  structuredChatNameReadsSource,
  structuredChatShownName
} from '@/runtime/native-chat/naming/structured-chat-shown-name'
import {
  getStructuredAgentSessionStatusFeed,
  type StructuredAgentSessionStatusFeedOwner
} from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { foldDottedI } from '#shared/palette-match/normalized-text'
import { preparePaletteQuery } from '#shared/palette-match/palette-query'

export type PaletteChatName = {
  hostId: ExecutionHostId
  sessionId: string
  workspaceId: string
  /** The saved name as shown; '' while unnamed, which no query matches. */
  name: string
  folded: string
  userNamed: boolean
  agent: string | undefined
  /** As of this opening, so a chat that is working never changes place. */
  updatedAt: number
  forkSourceId: string | null
  /** A group member's own chat opens as its room and goes by the room's name. */
  inRoom: boolean
}

type HostChats = { newestFirst: PaletteChatName[]; byId: Map<string, PaletteChatName> }
type HostNames = {
  hostId: ExecutionHostId
  feed: StructuredAgentSessionStatusFeedOwner
  /** Null until first read; kept while everything is read again. */
  chats: HostChats | null
  cancelRead?: () => void
}

const SINGLE_SPACED_ASCII = /^(?: ?[!-~])*$/

/** Same folding as `preparePaletteQuery`, without the offsets only a drawn match needs. */
function foldName(name: string): string {
  if (SINGLE_SPACED_ASCII.test(name)) {
    return name.toLowerCase()
  }
  return foldDottedI(name.normalize('NFC').toLowerCase())
    .replaceAll('\u03c2', '\u03c3')
    .replace(/\s+/g, ' ')
}

function readChat({ hostId, feed }: HostNames, sessionId: string): PaletteChatName | null {
  const place = feed.getChatPlaces()?.byId.get(sessionId)
  if (!place) {
    return null
  }
  const names = feed.getNamingSnapshot()
  const note = names.get(sessionId)
  const forkSourceId = structuredChatNameReadsSource(note)
  const shown = structuredChatShownName(feed, sessionId)?.trim() ?? ''
  // An older fork of an unnamed chat shows only its agent's label, which is nobody's name.
  const labelOnly =
    forkSourceId !== null &&
    shown !== note?.conversationName?.trim() &&
    !names.get(forkSourceId)?.conversationName?.trim()
  const name = labelOnly ? '' : shown
  return {
    hostId,
    sessionId,
    workspaceId: place.workspace.id,
    name,
    folded: foldName(name),
    userNamed: note?.conversationNameSource === 'user',
    agent: note?.agent,
    updatedAt: place.updatedAt,
    forkSourceId,
    inRoom: isBotGroupMemberSession(sessionId)
  }
}

function compareNewest(a: PaletteChatName, b: PaletteChatName): number {
  return b.updatedAt - a.updatedAt || (a.sessionId < b.sessionId ? -1 : 1)
}

const READ_SLICE = 1000

/** Reads a computer's chats in slices, so a long history never holds up a key. */
function* readSlices(host: HostNames): Generator<undefined, HostChats> {
  const byId = new Map<string, PaletteChatName>()
  const newestFirst: PaletteChatName[] = []
  const ids = [...(host.feed.getChatPlaces()?.byId.keys() ?? [])]
  for (let at = 0; at < ids.length; at += READ_SLICE) {
    const slice = ids.slice(at, at + READ_SLICE).flatMap((id) => readChat(host, id) ?? [])
    slice.forEach((chat) => byId.set(chat.sessionId, chat))
    newestFirst.push(...slice.sort(compareNewest))
    yield
  }
  // Each slice is in order, so this only merges them.
  return { newestFirst: newestFirst.sort(compareNewest), byId }
}

/** A search that cannot wait for the slices takes the rest at once. */
function readHost(host: HostNames): HostChats {
  if (!host.chats) {
    const reading = readSlices(host)
    let step = reading.next()
    while (!step.done) {
      step = reading.next()
    }
    host.chats = step.value
  }
  return host.chats
}

function patchChat(host: HostNames, sessionId: string): void {
  const { newestFirst, byId } = readHost(host)
  const held = byId.get(sessionId)
  const next = readChat(host, sessionId)
  if (held && next) {
    Object.assign(held, next, { updatedAt: held.updatedAt })
  } else if (held) {
    byId.delete(sessionId)
    newestFirst.splice(newestFirst.indexOf(held), 1)
  } else if (next) {
    byId.set(sessionId, next)
    const at = newestFirst.findIndex((chat) => compareNewest(next, chat) < 0)
    newestFirst.splice(at === -1 ? newestFirst.length : at, 0, next)
  }
}

function startRead(host: HostNames, onRead: () => void): void {
  host.cancelRead?.()
  const held = host.chats
  const reading = readSlices(host)
  let timer = setTimeout(function next() {
    const step = reading.next()
    if (!step.done) {
      timer = setTimeout(next, 0)
      return
    }
    host.cancelRead = undefined
    // A first search may already have read it all.
    if (host.chats === held) {
      host.chats = step.value
      onRead()
    }
  }, 0)
  host.cancelRead = () => clearTimeout(timer)
}

function applyChange(host: HostNames, change: ReadonlySet<string> | null, onRead: () => void) {
  // A change under a running read, or a bulk one, is simplest read again.
  if (!change || change.size > 100 || host.cancelRead) {
    startRead(host, onRead)
    return
  }
  const forks = readHost(host).newestFirst.filter(
    ({ forkSourceId }) => forkSourceId !== null && change.has(forkSourceId)
  )
  new Set([...change, ...forks.map((chat) => chat.sessionId)]).forEach((id) => patchChat(host, id))
  onRead()
}

/** One opening's saved chat names, read from the feeds that already hold them and held open while subscribed. */
export function createPaletteChatNames(hostIds: readonly ExecutionHostId[]) {
  const hosts: HostNames[] = []
  for (const hostId of hostIds) {
    const target = structuredAgentSessionTargetForHost(hostId)
    if (target) {
      hosts.push({ hostId, feed: getStructuredAgentSessionStatusFeed(target), chats: null })
    }
  }
  let searched = false
  // Copied on every change, so its identity says when to search again.
  let names = {
    /** By `paletteChatId`; undefined once the chat is gone. */
    find: (id: string): PaletteChatName | undefined => {
      const [hostId, sessionId = ''] = id.split('\n')
      const host = hosts.find((candidate) => candidate.hostId === hostId)
      return host && readHost(host).byId.get(sessionId)
    },
    /** Every eligible match: the whole name, then its start, then all words anywhere; newest first in each. */
    search: (
      query: string,
      isEligible: (chat: PaletteChatName) => boolean,
      roomName: (chat: PaletteChatName) => string
    ): PaletteChatName[] => {
      const prepared = preparePaletteQuery(query)
      if (prepared.state !== 'ready') {
        return []
      }
      searched = true
      const { normalized } = prepared
      const words = prepared.tokens.map((token) => token.text)
      const whole: PaletteChatName[] = []
      const starts: PaletteChatName[] = []
      const contains: PaletteChatName[] = []
      for (const host of hosts) {
        for (const chat of readHost(host).newestFirst) {
          const folded = chat.inRoom ? foldName(roomName(chat)) : chat.folded
          if (words.every((word) => folded.includes(word)) && isEligible(chat)) {
            const isStart = folded.startsWith(normalized)
            const tier = folded === normalized ? whole : isStart ? starts : contains
            tier.push(chat)
          }
        }
      }
      return [whole, starts, contains].flatMap((tier) =>
        hosts.length > 1 ? tier.sort(compareNewest) : tier
      )
    }
  }
  return {
    getNames: () => names,
    subscribe: (listener: () => void) => {
      const stops = hosts.flatMap((host) => {
        const onRead = (): void => {
          names = { ...names }
          // Until something is typed no row depends on the names.
          if (searched) {
            listener()
          }
        }
        startRead(host, onRead)
        return [
          () => host.cancelRead?.(),
          host.feed.subscribeChatPlaces((change) => applyChange(host, change, onRead)),
          host.feed.activate()
        ]
      })
      return () => stops.forEach((stop) => stop())
    }
  }
}
