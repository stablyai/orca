// What bot-item-mark-host-sync holds while it runs: each bot's ordered intents, sends on their way, the host's
// last reply to this window per bot, and when each mark last changed here. Cleared on stop.
import { readBotHostReadSent } from '@/lib/bot-catalog-snapshot'
import { createHostRetryBackoff } from '@/lib/send-retry-scheduling'
import type { Bot } from '../../../shared/bot-types'
import {
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  createBotItemMarkPruneRetries,
  createBotItemMarkPruneTries,
  createBotItemMarkSendCounts,
  splitBotItemMarkKey,
  type BotItemMarkQueues
} from './bot-item-mark-host-calls'
import {
  normalizeBotItemActivityMarksByUid,
  sameBotItemActivityMark,
  type BotItemActivityMark
} from '../../../shared/bots/bot-item-activity-marks'
import {
  emptyBotItemIntentQueue,
  hasQueuedBotItemEdit,
  type BotItemIntentQueue,
  type BotItemMarkPatch
} from '../../../shared/bots/bot-item-intent-queue'
import type { BotItemIntent } from '../../../shared/bots/bot-item-read-state'

export type Marks = Readonly<Record<string, BotItemActivityMark>>
export type BotOnHost = Pick<Bot, 'id' | 'hostId'>

/** What a queued Mark all read gets when it reaches the head of its bot's queue. */
export type BotItemReadAllControl = {
  /** Its place in this window's order, for the host's fence. */
  intent: BotItemIntent
  /** Aborted when the sync stops. */
  signal: AbortSignal
  /** Whether it is still its bot's queued Mark all read: a reply after that is ignored with its effects. */
  isCurrent: () => boolean
  /** Whether it may be sent again: no Unread was made after its click. */
  mayResend: () => boolean
}

/** A Mark all read's own call, run when it reaches the head; the next intent goes once it settles. */
export type BotItemReadAllJob = { run: (control: BotItemReadAllControl) => Promise<void> }

export type IntentQueue = BotItemIntentQueue<BotItemReadAllJob>

type SyncState = {
  client: string
  lastSeq: number
  synced: Marks | null
  adopting: boolean
  generation: number
  markSeq: number
}

export const sync: SyncState = {
  /** This window's id in a host's intent fence, new each run: 1-64 characters. */
  client: '',
  /** Every intent's place in this window's order: one counter for all bots, so it only grows per bot too. */
  lastSeq: 0,
  /** The marks this window last sent or adopted, so an adopted change is never sent back. Null while stopped. */
  synced: null,
  /** True while host marks are being adopted, so the store change they cause is not sent back. */
  adopting: false,
  /** Bumped on stop: a send answered after it must not requeue or reschedule anything. */
  generation: 0,
  /** Each change of this window's marks, written or adopted. */
  markSeq: 0
}

/** Sends per key not yet answered: a bot list read from before the send must not undo them. */
export const inFlight = createBotItemMarkSendCounts()
export const sendingBots = new Set<string>()
export const retries = createHostRetryBackoff()
/** Each bot's ordered edits and Mark all reads, by `hostId\0botId`. */
export const intents = new Map<string, { bot: BotOnHost; queue: IntentQueue }>()
/** Prune asks for hosts that take them (never a watermark host's); their `marks` stay empty. */
export const prunes: BotItemMarkQueues = new Map()
export const pruneTries = createBotItemMarkPruneTries()
export const pruneRetries = createBotItemMarkPruneRetries(pruneTries)
/** Bot hosts that answered method_not_found; they keep marks on each device as before. */
export const unsupportedHosts = new Set<string>()
/** Mark all reads on their way, aborted on stop. */
export const readAllAborts = new Set<AbortController>()
/** Per bot, its host's last reply to this window: its marks (null: absent) stand over the catalog's until a list
 *  read sent after the reply (`sent`, its send number then) is published. */
export type BotItemAck = { sent: number; marks: Map<string, BotItemActivityMark | null> }
export const acks = new Map<string, BotItemAck>()
/** When each key's mark last changed here: a list read sent before that can't say the item is gone. */
export const touchedSeq = new Map<string, number>()

export const botKeyOf = (hostId: string, botId: string): string => `${hostId}\u0000${botId}`

const overlayListeners = new Set<() => void>()
/** Moves whenever what this window holds over a host's marks changes: an edit queued or settled, a reply taken. */
export const overlay = { version: 0 }

export function bumpBotItemMarkOverlay(): void {
  overlay.version += 1
  overlayListeners.forEach((listener) => listener())
}

export function subscribeBotItemMarkOverlay(listener: () => void): () => void {
  overlayListeners.add(listener)
  return () => {
    overlayListeners.delete(listener)
  }
}

export function readBotItemMarkOverlayVersion(): number {
  return overlay.version
}

export function intentQueueOf(hostId: string, botId: string): IntentQueue {
  const botKey = botKeyOf(hostId, botId)
  let entry = intents.get(botKey)
  if (!entry) {
    entry = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hostId is the bot's own host id, split from a key built from it.
      bot: { id: botId, hostId: hostId as Bot['hostId'] },
      queue: emptyBotItemIntentQueue()
    }
    intents.set(botKey, entry)
  }
  return entry.queue
}

/** A key stays this window's while an edit for it is queued or a send of it is unanswered. */
export function isProtected(key: string): boolean {
  const parts = splitBotItemMarkKey(key)
  return (
    inFlight.has(key) ||
    Boolean(
      parts &&
      hasQueuedBotItemEdit(intents.get(botKeyOf(parts.hostId, parts.botId))?.queue, parts.uid)
    )
  )
}

/** The bot's queued edits not yet on their way, as one map, so an answered prune ask can tell it was edited. */
export function queuedEdits(botKey: string): BotItemMarkPatch {
  const marks: BotItemMarkPatch = {}
  for (const entry of intents.get(botKey)?.queue.entries ?? []) {
    if (entry.kind === 'marks' && !entry.sent) {
      Object.assign(marks, entry.marks)
    }
  }
  return marks
}

/** Notes each key whose mark changed between the two maps, and forgets each key gone. */
export function noteBotItemMarksTouched(previous: Marks, current: Marks): void {
  for (const key in current) {
    if (!sameBotItemActivityMark(previous[key], current[key])) {
      touchedSeq.set(key, ++sync.markSeq)
    }
  }
  for (const key in previous) {
    if (!Object.hasOwn(current, key)) {
      touchedSeq.delete(key)
    }
  }
}

/** A `bots.items.owner.mark` or `opened` reply: the bot's whole marks map and its cursor. Null for any other
 *  shape, which is a failed write, never an empty map. */
export function readBotItemMarkReply(
  reply: unknown
): { marks: Record<string, BotItemActivityMark>; seenEventId: string | undefined } | null {
  if (typeof reply !== 'object' || reply === null || !('marks' in reply)) {
    return null
  }
  const raw = reply.marks
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }
  const seen = 'seenEventId' in reply ? reply.seenEventId : undefined
  if (seen !== undefined && typeof seen !== 'string') {
    return null
  }
  return { marks: normalizeBotItemActivityMarksByUid(raw) ?? {}, seenEventId: seen }
}

/** The bot's held reply, retired once a list read sent after it is published. */
export function currentAck(hostId: ExecutionHostId, botKey: string): BotItemAck | undefined {
  const ack = acks.get(botKey)
  if (ack && readBotHostReadSent(hostId) > ack.sent) {
    acks.delete(botKey)
    return undefined
  }
  return ack
}

/** Retires every held reply a newer list read of its host superseded; true when one was. */
export function retireAnsweredAcks(): boolean {
  let retired = false
  for (const [botKey, ack] of acks) {
    const hostId = normalizeExecutionHostId(botKey.slice(0, botKey.indexOf('\u0000')))
    if (hostId && readBotHostReadSent(hostId) > ack.sent) {
      acks.delete(botKey)
      retired = true
    }
  }
  return retired
}

/** The bot's host marks as this window holds them: the catalog's, with its last reply over them until a list
 *  read sent after that reply is published. */
export function heldHostMarks(bot: Bot, botKey: string): Marks | undefined {
  const hostMarks = bot.itemActivityMarks
  const ack = hostMarks === undefined ? undefined : currentAck(bot.hostId, botKey)
  if (!ack || hostMarks === undefined) {
    return hostMarks
  }
  const marks: Record<string, BotItemActivityMark> = { ...hostMarks }
  for (const [uid, mark] of ack.marks) {
    if (mark) {
      marks[uid] = mark
    } else {
      delete marks[uid]
    }
  }
  return marks
}

export function clearBotItemMarkHostState(): void {
  readAllAborts.forEach((abort) => abort.abort())
  readAllAborts.clear()
  intents.clear()
  prunes.clear()
  pruneTries.clear()
  inFlight.clear()
  sendingBots.clear()
  acks.clear()
  touchedSeq.clear()
  retries.clear()
  pruneRetries.clear()
  bumpBotItemMarkOverlay()
}
