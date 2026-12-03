// Live mail between residents: each observed message joins its sender→recipient exchange, which
// shows briefly and then expires; nothing is queued or replayed, and stored never means read.
import type {
  HotelMailMessage,
  HotelMailParty
} from '../../../../../shared/orchestration/hotel/hotel-mail-traffic'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { HotelResident } from './hotel-residents'

/** How long an exchange stays after its newest message. */
export const HOTEL_MAIL_EXCHANGE_TTL_MS = 12_000
/** Messages an exchange keeps for inspection while it is live. */
const EXCHANGE_MESSAGE_LIMIT = 5
const EXCHANGE_LIMIT = 200
const SEEN_ID_LIMIT = 2000
/** Message ids an exchange remembers, so a second host's copy of one can still find it. */
const EXCHANGE_ID_LIMIT = 1000

export type HotelMailEnd = {
  /** The resident the party is, when the window observes it. */
  residentKey?: string
  /** The address as the storing host spelled it. */
  address: string
  /** The computer the party is on, when known: the storing host, or the paired server it named. */
  hostId?: string
  /** The storing host placed the party on another server. */
  elsewhere?: true
}

export type HotelMailItem = Pick<
  HotelMailMessage,
  'id' | 'type' | 'subject' | 'body' | 'truncated' | 'storedAt'
>

export type HotelMailExchange = {
  id: string
  hostId: string
  from: HotelMailEnd
  to: HotelMailEnd
  /** Every message observed in this exchange while live; `messages` keeps only the latest few. */
  count: number
  messages: HotelMailItem[]
  /** The messages counted here, newest first, each with when it was first observed. A copy of one
   *  seen from another host keeps that first time: a duplicate is not fresh traffic. */
  seen: { id: string; at: number }[]
  firstSeenAt: number
  lastSeenAt: number
}

export type HotelMailState = {
  exchanges: HotelMailExchange[]
  /** Message ids already counted, so one message seen from two hosts counts once. */
  seenIds: string[]
}

export const EMPTY_HOTEL_MAIL: HotelMailState = { exchanges: [], seenIds: [] }

export type HotelResidentAddressIndex = {
  bySession: Map<string, string>
  byPane: Map<string, string>
  byHandle: Map<string, string>
}

/** The host whose mailbox stores a resident's mail. An SSH workspace's terminals are this app's own:
 *  the local runtime issues their handles and their CLI mail is relayed into the local store. */
export function hotelMailboxHostId(hostId: string): string {
  return parseExecutionHostId(hostId)?.kind === 'ssh' ? 'local' : hostId
}

/** Index residents by every identity mail can name them by, scoped to the mailbox that stores it. */
export function indexHotelResidentAddresses(
  residents: readonly HotelResident[]
): HotelResidentAddressIndex {
  const index: HotelResidentAddressIndex = {
    bySession: new Map(),
    byPane: new Map(),
    byHandle: new Map()
  }
  for (const resident of residents) {
    if (resident.retainedSince !== undefined) {
      continue
    }
    const host = hotelMailboxHostId(resident.hostId)
    for (const id of resident.addresses.orcaSessionIds) {
      index.bySession.set(`${host}|${id}`, resident.key)
    }
    for (const paneKey of resident.addresses.paneKeys) {
      index.byPane.set(`${host}|${paneKey}`, resident.key)
    }
    for (const handle of resident.addresses.terminalHandles) {
      index.byHandle.set(`${host}|${handle}`, resident.key)
    }
  }
  return index
}

const ORCA_SESSION_PREFIX = 'orca_session_id:'

/** The resident a party is, as the host that stored the mail places it. A party that host placed on
 *  another server never matches a same-spelled identity of its own; a server it names is looked up
 *  only when this window knows that server by the same id (the storing host is this computer). */
export function resolveHotelMailParty(
  hostId: string,
  party: HotelMailParty,
  index: HotelResidentAddressIndex
): HotelMailEnd {
  if (party.elsewhere) {
    const remote = party.remote && hostId === 'local' ? party.remote : undefined
    const remoteHost = remote ? toRuntimeExecutionHostId(remote.environmentId) : undefined
    const key =
      remoteHost && remote?.handle
        ? index.byHandle.get(`${remoteHost}|${remote.handle}`)
        : undefined
    return {
      address: party.address,
      elsewhere: true,
      ...(remoteHost ? { hostId: remoteHost } : {}),
      ...(key ? { residentKey: key } : {})
    }
  }
  const end: HotelMailEnd = { address: party.address, hostId }
  const location = party.location
  let key: string | undefined
  if (location?.kind === 'chat') {
    key = index.bySession.get(`${hostId}|${location.sessionId}`)
  } else if (location?.kind === 'terminal') {
    key =
      (location.paneKey ? index.byPane.get(`${hostId}|${location.paneKey}`) : undefined) ??
      index.byHandle.get(`${hostId}|${location.handle}`)
  } else if (party.address.startsWith(ORCA_SESSION_PREFIX)) {
    key = index.bySession.get(`${hostId}|${party.address.slice(ORCA_SESSION_PREFIX.length)}`)
  } else {
    key = index.byHandle.get(`${hostId}|${party.address}`)
  }
  return key ? { ...end, residentKey: key } : end
}

/** An unresolved party is only the same as another on the same computer, or both unplaced elsewhere
 *  by the same storing host. */
function endId(end: HotelMailEnd, storingHostId: string): string {
  if (end.residentKey) {
    return end.residentKey
  }
  const where = end.hostId ?? `${storingHostId}>elsewhere`
  return `${where}|address:${end.address}`
}

/** A second host's copy of a message may place an end the first could not; keep the better of each. */
function betterEnd(current: HotelMailEnd, other: HotelMailEnd): HotelMailEnd {
  return !current.residentKey && other.residentKey ? other : current
}

/** Fold one observed message in. A copy of a counted message (seen from another host) changes
 *  nothing unless it places an end the first copy could not, which moves that message to the right
 *  exchange; it is never counted twice. */
export function addHotelMail(
  state: HotelMailState,
  args: {
    hostId: string
    message: HotelMailMessage
    from: HotelMailEnd
    to: HotelMailEnd
    now: number
  }
): HotelMailState {
  const { message, now } = args
  const live = expireHotelMail(state, now).exchanges
  let from = args.from
  let to = args.to
  let exchanges = live
  let isRepeat = false
  let observedAt = now
  // A live exchange holding the message is the surest record of it; the bounded id history covers
  // messages no live exchange holds any more.
  const holder = live.find((exchange) => exchange.seen.some((entry) => entry.id === message.id))
  if (holder) {
    from = betterEnd(holder.from, args.from)
    to = betterEnd(holder.to, args.to)
    if (from === holder.from && to === holder.to) {
      return state
    }
    observedAt = holder.seen.find((entry) => entry.id === message.id)?.at ?? holder.firstSeenAt
    // A copy of a message whose own time has passed changes nothing: it is not shown anywhere anew.
    if (now - observedAt >= HOTEL_MAIL_EXCHANGE_TTL_MS) {
      return state
    }
    isRepeat = true
    exchanges = withoutMessage(live, holder, message.id)
  } else if (state.seenIds.includes(message.id)) {
    return state
  }
  const id = `${endId(from, args.hostId)}\u0000${endId(to, args.hostId)}`
  const item: HotelMailItem = {
    id: message.id,
    type: message.type,
    subject: message.subject,
    body: message.body,
    ...(message.truncated ? { truncated: true as const } : {}),
    storedAt: message.storedAt
  }
  const existing = exchanges.find((exchange) => exchange.id === id)
  const seen = existing
    ? [{ id: message.id, at: observedAt }, ...existing.seen].slice(0, EXCHANGE_ID_LIMIT)
    : []
  // The latest few by first observation: a moved older message never pushes out a newer one.
  const firstSeen = new Map(seen.map((entry) => [entry.id, entry.at]))
  const exchange: HotelMailExchange = existing
    ? {
        ...existing,
        from: betterEnd(existing.from, from),
        to: betterEnd(existing.to, to),
        count: existing.count + 1,
        messages: [item, ...existing.messages]
          .sort((a, b) => (firstSeen.get(b.id) ?? 0) - (firstSeen.get(a.id) ?? 0))
          .slice(0, EXCHANGE_MESSAGE_LIMIT),
        seen,
        firstSeenAt: Math.min(existing.firstSeenAt, observedAt),
        lastSeenAt: Math.max(existing.lastSeenAt, observedAt)
      }
    : {
        id,
        hostId: args.hostId,
        from,
        to,
        count: 1,
        messages: [item],
        seen: [{ id: message.id, at: observedAt }],
        firstSeenAt: observedAt,
        lastSeenAt: observedAt
      }
  const others = exchanges.filter((candidate) => candidate.id !== id)
  // A moved message whose own time has passed is gone, wherever it now belongs.
  return expireHotelMail(
    {
      exchanges: [exchange, ...others].slice(0, EXCHANGE_LIMIT),
      seenIds: isRepeat ? state.seenIds : [message.id, ...state.seenIds].slice(0, SEEN_ID_LIMIT)
    },
    now
  )
}

/** Take one message out of the exchange that held it; an exchange left empty is gone, and one left
 *  holding older messages lives only as long as they do. */
function withoutMessage(
  exchanges: readonly HotelMailExchange[],
  holder: HotelMailExchange,
  messageId: string
): HotelMailExchange[] {
  const rest = holder.seen.filter((entry) => entry.id !== messageId)
  if (holder.count <= 1 || rest.length === 0) {
    return exchanges.filter((exchange) => exchange !== holder)
  }
  const reduced: HotelMailExchange = {
    ...holder,
    count: holder.count - 1,
    messages: holder.messages.filter((item) => item.id !== messageId),
    seen: rest,
    lastSeenAt: Math.max(...rest.map((entry) => entry.at))
  }
  return exchanges.map((exchange) => (exchange === holder ? reduced : exchange))
}

/** Drop exchanges past their time; an expired effect is discarded, never queued. */
export function expireHotelMail(state: HotelMailState, now: number): HotelMailState {
  const exchanges = state.exchanges.filter(
    (exchange) => now - exchange.lastSeenAt < HOTEL_MAIL_EXCHANGE_TTL_MS
  )
  return exchanges.length === state.exchanges.length ? state : { ...state, exchanges }
}

/** When the next exchange expires, or null when none is shown. */
export function hotelMailNextExpiry(state: HotelMailState): number | null {
  if (state.exchanges.length === 0) {
    return null
  }
  return (
    Math.min(...state.exchanges.map((exchange) => exchange.lastSeenAt)) + HOTEL_MAIL_EXCHANGE_TTL_MS
  )
}
