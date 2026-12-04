// Activity's marks on bot items live on each bot's host (`itemActivityMarks` on the bot), so the desktop, a
// paired desktop and the phone agree. This window sends its per-item changes there and adopts the host's
// marks as each bot list read lands; hosts without the field keep the marks on this device only.
// Each bot's edits and Mark all reads go in one ordered queue (bot-item-mark-host-sends): a host that keeps the
// read cursor below the oldest unread item (`itemsWatermark`) is told each call's place in that order.
import { useAppStore } from '@/store'
import {
  readBotHostItemsWatermark,
  readBots,
  subscribeBotHostReadTicket,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { botHostLinkReadMark } from '@/lib/bot-host-link-read'
import { noteBotItemsSeen } from '@/lib/bot-items-seen'
import { endBotItemReadAllLifetime } from '@/lib/bot-item-read-all-overlay'
import { addBotItemMarkPrunes } from './bot-item-mark-host-calls'
import {
  BOT_ITEM_ACTIVITY_MARKS_MAX,
  botItemActivityMarkKey,
  botItemMarkKeysByBot,
  sameBotItemActivityMark as sameMark,
  type BotItemActivityMark
} from '../../../shared/bots/bot-item-activity-marks'
import { activityMarkSeedKey } from '../../../shared/agent-status/activity-marks/activity-mark-seeds'
import { createNonSecureContextUuid } from '../../../shared/identifiers/non-secure-context-uuid'
import { isBotItemMarkHostAuthority, isBotItemMarkKeyHostAuthority } from './bot-item-marks-for-bot'
import {
  acks,
  botKeyOf,
  bumpBotItemMarkOverlay,
  clearBotItemMarkHostState,
  heldHostMarks,
  isProtected,
  noteBotItemMarksTouched,
  pruneTries,
  prunes,
  readBotItemMarkReply,
  retireAnsweredAcks,
  sync,
  touchedSeq,
  unsupportedHosts,
  type BotItemReadAllJob,
  type BotOnHost,
  type Marks
} from './bot-item-mark-host-state'
import {
  cancelBotItemMarkFlush,
  flushBotItemMarksSoon,
  queueBotItemMark as queue,
  queueBotItemReadAllIntent,
  scheduleBotItemMarkFlush,
  seedingBots,
  sendHooks
} from './bot-item-mark-host-sends'

export type { BotItemReadAllControl, BotItemReadAllJob } from './bot-item-mark-host-state'
export { readBotItemMarkReply } from './bot-item-mark-host-state'

/** Bots whose last reply this window holds until a list read sent after it lands. */
const MAX_ACKS = 200
/** Bots adopted once since start: an unseeded bot's local-only marks are sent at most once a run. */
const adoptedBots = new Set<string>()
/** Per bot, the host marks and local map last adopted with nothing held back, so an unchanged bot is skipped. */
const settledBots = new Map<string, { hostMarks: Marks; local: Marks }>()

/**
 * Queues a Mark all read of the bot up to event `through`, behind every edit made before it: an older edit not
 * yet sent loses what the Mark all read covers. Null while the sync is stopped. `job` runs at the head.
 */
export function queueBotItemReadAll(
  bot: BotOnHost,
  through: number,
  job: BotItemReadAllJob
): { seq: number; lifetime: number } | null {
  if (sync.synced === null || unsupportedHosts.has(bot.hostId)) {
    return null
  }
  // `lifetime`: this sync's, which its stop ends (endBotItemReadAllLifetime), sent or not.
  return { ...queueBotItemReadAllIntent(bot, through, job), lifetime: sync.generation }
}

/**
 * Asks the bot's host to drop marks the inbox thinks no longer decide anything (`pruneBotItemMarksPatch`), instead
 * of dropping them here: the host checks each against its own items and this window adopts the result. False when
 * the host keeps no marks (or this sync isn't running): the caller then applies its cleanups on this device alone.
 * A host whose bots.list says `itemsWatermark` judges its marks on every edit itself: it is never asked, and
 * nothing is dropped here either (true).
 * `token`: the list read they came from; a mark already asked about from it isn't asked about again.
 */
export function queueBotItemMarkPrunes(
  bot: BotOnHost,
  marks: Readonly<Record<string, BotItemActivityMark>>,
  token: number
): boolean {
  if (sync.synced === null || unsupportedHosts.has(bot.hostId)) {
    return false
  }
  if (readBotHostItemsWatermark(bot.hostId)) {
    return true
  }
  if (addBotItemMarkPrunes(prunes, pruneTries, marks, token, isProtected)) {
    scheduleBotItemMarkFlush(Date.now() + 100)
  }
  return true
}

/**
 * Adopts a host's reply to this window's read-state call: its cursor at once, and its whole marks map over the
 * catalog's until a list read sent after it lands. A mark the bot showed before (in the catalog or an earlier
 * reply) and the reply lacks is gone. False when the reply isn't one.
 */
export function adoptBotItemMarkReply(bot: BotOnHost, reply: unknown): boolean {
  const read = readBotItemMarkReply(reply)
  if (!read || sync.synced === null) {
    return false
  }
  if (read.seenEventId) {
    noteBotItemsSeen(bot, read.seenEventId)
  }
  const botKey = botKeyOf(bot.hostId, bot.id)
  const listed = readBots().find((entry) => entry.hostId === bot.hostId && entry.id === bot.id)
  const marks = new Map<string, BotItemActivityMark | null>()
  for (const uid of [
    ...Object.keys(listed?.itemActivityMarks ?? {}),
    ...(acks.get(botKey)?.marks.keys() ?? [])
  ]) {
    marks.set(uid, null)
  }
  for (const [uid, mark] of Object.entries(read.marks)) {
    marks.set(uid, mark)
  }
  acks.delete(botKey)
  acks.set(botKey, { sent: botHostLinkReadMark(), marks })
  bumpBotItemMarkOverlay()
  const oldest = acks.size > MAX_ACKS ? acks.keys().next().value : undefined
  if (oldest !== undefined) {
    acks.delete(oldest)
  }
  settledBots.delete(botKey)
  adoptHostMarks()
  return true
}

/** Adopts each bot's host marks for its items; a key this window is still sending keeps its own value. */
function adoptHostMarks(): void {
  const state = useAppStore.getState()
  // Before hydration the store holds none of this device's marks yet.
  if (!state.persistedUIReady) {
    return
  }
  // A retry held while its host was offline goes once the host's bots are read again.
  flushBotItemMarksSoon()
  const current = state.botItemActivityMarks
  const seeds = new Set(state.activityMarkSeeds)
  let keysByBot: Map<string, string[]> | null = null
  const patch: Record<string, BotItemActivityMark | null> = {}
  for (const bot of readBots()) {
    const prefix = botItemActivityMarkKey(bot.hostId, bot.id, '')
    const botKey = prefix.slice(0, -1)
    const hostMarks = heldHostMarks(bot, botKey)
    if (hostMarks === undefined) {
      continue
    }
    const settled = settledBots.get(botKey)
    if (settled?.hostMarks === hostMarks && settled.local === current) {
      continue
    }
    keysByBot ??= botItemMarkKeysByBot(current)
    // Until this device has once sent a bot its own marks, a mark the host lacks may be one it never had. A
    // watermark host's record decides its marks: this store only mirrors it, so nothing here is sent to it.
    const seeded =
      isBotItemMarkHostAuthority(bot.hostId) || seeds.has(activityMarkSeedKey('bot', botKey))
    const seedNow = !seeded && !adoptedBots.has(botKey)
    adoptedBots.add(botKey)
    let held = false
    let seeding = false
    for (const [uid, mark] of Object.entries(hostMarks)) {
      const key = prefix + uid
      if (isProtected(key)) {
        held = true
      } else if (!sameMark(current[key], mark)) {
        patch[key] = mark
      }
    }
    for (const key of keysByBot.get(botKey) ?? []) {
      if (Object.hasOwn(hostMarks, key.slice(prefix.length))) {
        continue
      }
      if (isProtected(key)) {
        held = true
      } else if (seedNow) {
        queue(key, current[key], false)
        seeding = true
        held = true
      } else if (!seeded) {
        // A seed send that didn't land this run: kept here until a later run sends it.
        held = true
      } else {
        patch[key] = null
      }
    }
    if (seeding) {
      seedingBots.add(botKey)
    } else if (seedNow) {
      useAppStore.getState().addActivityMarkSeed(activityMarkSeedKey('bot', botKey))
    }
    // A reply held over the catalog makes a new map each time: it settles once a later list replaces it.
    if (held || acks.has(botKey)) {
      settledBots.delete(botKey)
    } else {
      settledBots.set(botKey, { hostMarks, local: current })
    }
  }
  if (Object.keys(patch).length === 0) {
    return
  }
  sync.adopting = true
  try {
    useAppStore.getState().applyBotItemActivityMarks(patch)
  } finally {
    sync.adopting = false
  }
  sync.synced = useAppStore.getState().botItemActivityMarks
  // Settled against the map as applied: the store's cap may evict, which must not unsettle every bot.
  for (const entry of settledBots.values()) {
    if (entry.local === current) {
      entry.local = sync.synced
    }
  }
}

/** The number of this window's latest mark change: an item-list read sent now records it. */
export function readBotItemMarkSeq(): number {
  return sync.markSeq
}

/** When the key's mark last changed here, written or adopted; 0 for one unchanged since the sync started. */
export function readBotItemMarkTouchedSeq(key: string): number {
  return touchedSeq.get(key) ?? 0
}

/** Whether a store change of the key is this window's edit to send: not for a watermark host's (one check a host). */
function createHostAuthorityCheck(): (key: string) => boolean {
  const byHost = new Map<string, boolean>()
  return (key) => {
    const hostId = key.slice(0, key.indexOf('\u0000'))
    let send = byHost.get(hostId)
    if (send === undefined) {
      send = !isBotItemMarkKeyHostAuthority(hostId)
      byHost.set(hostId, send)
    }
    return send
  }
}

/** Starts syncing bot-item marks with each bot's host; returns the stop. */
export function startBotItemMarkHostSync(): () => void {
  sync.client = createNonSecureContextUuid()
  sync.synced = useAppStore.getState().botItemActivityMarks
  sendHooks.adoptReply = adoptBotItemMarkReply
  let ready = useAppStore.getState().persistedUIReady
  const stopStore = useAppStore.subscribe((state) => {
    const current = state.botItemActivityMarks
    if (!ready) {
      // Hydration's persisted map is not an edit: overlaps take the host's value on the first adoption.
      sync.synced = current
      ready = state.persistedUIReady
      if (ready) {
        // Stopped before the microtask runs: adoption must not queue sends without subscriptions.
        const scheduledIn = sync.generation
        queueMicrotask(() => {
          if (scheduledIn === sync.generation) {
            adoptHostMarks()
          }
        })
      }
      return
    }
    if (current === sync.synced) {
      return
    }
    const previous = sync.synced ?? {}
    sync.synced = current
    noteBotItemMarksTouched(previous, current)
    if (sync.adopting) {
      return
    }
    // A watermark host's edits were queued by applyBotItemMarkEdits before the store mirrored them: what the
    // store adds, evicts or trims for such a host is display only, never sent.
    const sent = createHostAuthorityCheck()
    for (const [key, mark] of Object.entries(current)) {
      if (!sameMark(previous[key], mark) && sent(key)) {
        queue(key, mark, mark.unread !== undefined && mark.unread !== previous[key]?.unread)
      }
    }
    // At the cap a missing key may be the store evicting its oldest mark, which the host must keep.
    if (Object.keys(current).length >= BOT_ITEM_ACTIVITY_MARKS_MAX) {
      return
    }
    for (const key of Object.keys(previous)) {
      if (!Object.hasOwn(current, key) && sent(key)) {
        queue(key, null, false)
      }
    }
  })
  const stopBots = subscribeToBotChanges(adoptHostMarks)
  // A newer list that changed nothing shown still retires the replies held until it: their overlay goes.
  const stopReadTickets = subscribeBotHostReadTicket(() => {
    if (retireAnsweredAcks()) {
      bumpBotItemMarkOverlay()
      adoptHostMarks()
    }
  })
  // The hosts' records decide their marks from now on.
  bumpBotItemMarkOverlay()
  adoptHostMarks()
  return () => {
    stopStore()
    stopBots()
    stopReadTickets()
    // Rows held read past an unconfirmed Mark all read wait on reads this sync no longer hears, and a Mark all read
    // still queued is dropped below: both read as they are.
    endBotItemReadAllLifetime(sync.generation)
    sync.synced = null
    sync.generation += 1
    clearBotItemMarkHostState()
    adoptedBots.clear()
    seedingBots.clear()
    settledBots.clear()
    cancelBotItemMarkFlush()
  }
}
