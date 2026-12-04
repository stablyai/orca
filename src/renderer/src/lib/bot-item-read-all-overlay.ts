// While a bot's Mark all read is on its way, its items up to the click's newest event read as read in this window:
// Activity's rows, the rail's dot and Home's live dots all read this one overlay, so they go read together and come
// back together when the call fails or its host's next list says it never applied.

type Provisional = { token: symbol; through: number; unreadAfter: Set<string> }

/** Per bot (`botRefKey`), the Mark all read on its way. */
const provisional = new Map<string, Provisional>()
const listeners = new Set<() => void>()
let version = 0

function notify(): void {
  version += 1
  listeners.forEach((listener) => listener())
}

export function subscribeBotItemReadAll(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Moves whenever a bot's Mark all read starts, ends, or an item of it is marked Unread meanwhile. */
export function readBotItemReadAllVersion(): number {
  return version
}

/** Whether a Mark all read on its way reads the item: its event is at or below the click's, and it wasn't marked
 *  Unread since. */
export function isBotItemReadByReadAll(botKey: string, uid: string, ol: number): boolean {
  const pending = provisional.get(botKey)
  return pending !== undefined && ol > 0 && ol <= pending.through && !pending.unreadAfter.has(uid)
}

/** The newest event a Mark all read on its way reads for the bot; 0 for none. An item marked Unread meanwhile
 *  carries its own Unread mark, which still lights what it lights. */
export function readBotItemReadAllThrough(botKey: string): number {
  return provisional.get(botKey)?.through ?? 0
}

export function hasBotItemReadAllProvisional(botKey: string): boolean {
  return provisional.has(botKey)
}

/** Items marked Unread while their bot's Mark all read is on its way: they show unread at once. */
export function noteBotItemsUnreadDuringReadAll(
  items: readonly { botKey: string; uid: string }[]
): void {
  let changed = false
  for (const { botKey, uid } of items) {
    const pending = provisional.get(botKey)
    if (pending && !pending.unreadAfter.has(uid)) {
      pending.unreadAfter.add(uid)
      changed = true
    }
  }
  if (changed) {
    notify()
  }
}

export function setBotItemReadAllProvisional(botKey: string, token: symbol, through: number): void {
  provisional.set(botKey, { token, through, unreadAfter: new Set() })
  notify()
}

/** Ends the bot's overlay, only if it is still this call's: a later click's stands. */
export function clearBotItemReadAllProvisional(botKey: string, token: symbol): void {
  if (provisional.get(botKey)?.token === token) {
    provisional.delete(botKey)
    notify()
  }
}

/** Each unconfirmed call's hold on its rows, by its release: all of them end with the sync that queued them. */
const holds = new Set<() => void>()

/** Keeps `release` until it runs or the sync stops; the returned drop forgets it without running it. */
export function registerBotItemReadAllHold(release: () => void): () => void {
  holds.add(release)
  return () => holds.delete(release)
}

/** Ends every hold now: the sync that would have read the hosts' answers stopped. A Set visits what is left as
 *  each release deletes itself. */
export function releaseBotItemReadAllHolds(): void {
  for (const release of holds) {
    release()
  }
}

export function resetBotItemReadAllOverlayForTest(): void {
  holds.clear()
  provisional.clear()
  listeners.clear()
  version = 0
}
