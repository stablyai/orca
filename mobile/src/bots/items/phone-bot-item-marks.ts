// The phone's per-item reads of a bot's Needs you items, kept on the bot's host (`itemActivityMarks`) so the
// desktop shows them too. Each send goes after the bot's previous one, numbered in this app session's order for
// the host's intent fence; its reply stands over the host's list until a list sent after it is published.
import { useSyncExternalStore } from 'react'
import * as z from 'zod'
import {
  normalizeBotItemActivityMarksByUid,
  type BotItemActivityMark
} from '../../../../src/shared/bots/bot-item-activity-marks'
import { parseBotItemEventId } from '../../../../src/shared/bots/bot-items'
import { createNonSecureContextUuid } from '../../../../src/shared/identifiers/non-secure-context-uuid'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import { RpcRefusedError } from '../../transport/rpc/rpc-refused-error'
import { onHostBotsAccepted, readHostBotsEntry } from '../host-bot-store'
import {
  captureHostBotsLifetime,
  isHostBotsLifetimeCurrent,
  onHostBotsKeyDropped,
  readHostBotsReadSeq
} from '../host-bots-lifetime'
import type { PhoneBot } from '../host-bots-operations'
import { readHostBots } from '../host-bots-read'

type Marks = Readonly<Record<string, BotItemActivityMark>>

/** A host's reply to a mark: validated strictly by shape first; only then are its entries salvaged one by one. */
const markReplySchema = z.object({
  marks: z.record(z.string(), z.unknown()),
  seenEventId: z.string().optional()
})

const itemsMark = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.items.owner.mark',
    method: 'bots.items.owner.mark',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-item-marks', z.unknown())
  })
)

type Overlay = {
  /** The newest list seq minted when the reply was taken: a list sent after it is newer. */
  ackSeq: number
  cursor: number | undefined
  /** Present: the host's mark after the reply; null: the reply had none. */
  uids: Map<string, BotItemActivityMark | null>
}

const overlays = new Map<string, Map<string, Overlay>>()
/** Marks sent and not yet answered, over everything else. */
const pending = new Map<string, Map<string, BotItemActivityMark | null>>()
/** Each bot's send chain, so its marks reach the host in the order they were made. */
const chains = new Map<string, Promise<void>>()
/** Execution hosts that refused the method this session: they get no more. */
const unsupported = new Set<string>()
const listeners = new Set<() => void>()
let version = 0
let lastIntentSeq = 0
let intentClient: string | null = null

const botKey = (hostKey: string, botId: string): string => `${hostKey}\u0000${botId}`

function notify(): void {
  version += 1
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Moves whenever a reply is taken or retired, or a send starts or ends. */
export function usePhoneBotItemMarksVersion(): number {
  return useSyncExternalStore(subscribe, () => version)
}

// A list sent after a reply says everything about the bot, whatever it holds: the reply retires.
onHostBotsAccepted((hostKey, seq, bots) => {
  const byBot = overlays.get(hostKey)
  if (!byBot) {
    return
  }
  const listed = new Set(bots.map((bot) => bot.id))
  let changed = false
  for (const [botId, overlay] of byBot) {
    if (seq > overlay.ackSeq || !listed.has(botId)) {
      byBot.delete(botId)
      changed = true
    }
  }
  if (byBot.size === 0) {
    overlays.delete(hostKey)
  }
  if (changed) {
    notify()
  }
})

// A dropped key's connection is gone: its replies, the marks still on their way through it and its send chains go
// with it, so a replacement connection starts clean and never waits behind the old one.
onHostBotsKeyDropped((hostKey) => {
  const prefix = botKey(hostKey, '')
  let changed = overlays.delete(hostKey)
  for (const key of pending.keys()) {
    if (key.startsWith(prefix)) {
      pending.delete(key)
      changed = true
    }
  }
  for (const key of chains.keys()) {
    if (key.startsWith(prefix)) {
      chains.delete(key)
    }
  }
  if (changed) {
    notify()
  }
})

/** The bot's marks as the phone holds them: the host's list, its last reply over it, this phone's sends over that. */
export function readPhoneBotItemMarks(
  hostKey: string,
  bot: Pick<PhoneBot, 'id' | 'itemActivityMarks'>
): Marks | undefined {
  if (bot.itemActivityMarks === undefined) {
    return undefined
  }
  const overlay = overlays.get(hostKey)?.get(bot.id)
  const sent = pending.get(botKey(hostKey, bot.id))
  if (!overlay && !sent) {
    return bot.itemActivityMarks
  }
  const marks: Record<string, BotItemActivityMark> = { ...bot.itemActivityMarks }
  for (const layer of [overlay?.uids, sent]) {
    for (const [uid, mark] of layer ?? []) {
      if (mark) {
        marks[uid] = mark
      } else {
        delete marks[uid]
      }
    }
  }
  return marks
}

/** The bot's read cursor as the phone knows it: the list's, or a later reply's. */
export function readPhoneBotItemsSeen(
  hostKey: string,
  bot: Pick<PhoneBot, 'id' | 'itemsSeen'>
): number {
  return Math.max(bot.itemsSeen ?? 0, overlays.get(hostKey)?.get(bot.id)?.cursor ?? 0)
}

/** Whether marks may go to this host's bot: it keeps them and hasn't refused the method. */
export function phoneBotTakesItemMarks(
  hostKey: string,
  bot: Pick<PhoneBot, 'itemActivityMarks'>
): boolean {
  return bot.itemActivityMarks !== undefined && !unsupported.has(hostKey)
}

function takeReply(
  hostKey: string,
  botId: string,
  reply: z.output<typeof markReplySchema>,
  visible: Iterable<string>
): void {
  const byBot = overlays.get(hostKey) ?? new Map<string, Overlay>()
  overlays.set(hostKey, byBot)
  const uids = new Map<string, BotItemActivityMark | null>()
  // A mark shown before (the list's or an earlier reply's) that the full reply lacks is gone.
  for (const uid of [...visible, ...(byBot.get(botId)?.uids.keys() ?? [])]) {
    uids.set(uid, null)
  }
  for (const [uid, mark] of Object.entries(normalizeBotItemActivityMarksByUid(reply.marks) ?? {})) {
    uids.set(uid, mark)
  }
  const cursor = reply.seenEventId
    ? (parseBotItemEventId(reply.seenEventId) ?? undefined)
    : undefined
  byBot.set(botId, { ackSeq: readHostBotsReadSeq(), cursor, uids })
}

/**
 * Sends the merged mark of one item (the host replaces an item's whole mark) after the bot's earlier sends.
 * The reply is taken only while the host's read lifetime it was sent in holds; `forbidden` or
 * `method_not_found` stops marks to that host for the session, anything else just drops this one. A mark is never
 * sent twice: `item_changed` (the host already took a call of this phone's numbered at or after it) reads the
 * host's bots again, so what it holds now decides the row.
 */
export function sendPhoneBotItemMark(
  client: RpcClient,
  hostKey: string,
  botId: string,
  uid: string,
  mark: BotItemActivityMark | null
): Promise<void> {
  const key = botKey(hostKey, botId)
  const life = captureHostBotsLifetime(hostKey, client)
  // A connection since replaced, or a host that refused marks, sends nothing and touches nothing: the current
  // connection's pending marks and sends are its own.
  if (unsupported.has(hostKey) || !isHostBotsLifetimeCurrent(life, client)) {
    return Promise.resolve()
  }
  intentClient ??= createNonSecureContextUuid()
  const intent = { client: intentClient, seq: ++lastIntentSeq }
  const sent = pending.get(key) ?? new Map<string, BotItemActivityMark | null>()
  pending.set(key, sent)
  sent.set(uid, mark)
  notify()
  const run = async (): Promise<void> => {
    try {
      if (unsupported.has(hostKey) || !isHostBotsLifetimeCurrent(life, client)) {
        return
      }
      const watermark = readHostBotsEntry(hostKey)?.itemsWatermark === true
      const reply = await itemsMark.request(
        client,
        { botId, marks: { [uid]: mark }, ...(watermark ? { intent } : {}) },
        { failWhenDisconnected: true }
      )
      const value = markReplySchema.safeParse(itemsMark.interpret(reply))
      // The reply belongs to the connection and host it was sent through, and the bot must still be listed there.
      const listed = readHostBotsEntry(hostKey)?.bots.find((bot) => bot.id === botId)
      if (!value.success || !listed || !isHostBotsLifetimeCurrent(life, client)) {
        return
      }
      takeReply(hostKey, botId, value.data, Object.keys(listed.itemActivityMarks ?? {}))
    } catch (error) {
      // A refusal through a connection since replaced says nothing of the host as it is now.
      if (!isHostBotsLifetimeCurrent(life, client)) {
        return
      }
      if (
        error instanceof RpcRefusedError &&
        (error.code === 'forbidden' || error.code === 'method_not_found')
      ) {
        unsupported.add(hostKey)
      } else if (error instanceof RpcRefusedError && error.code === 'item_changed') {
        // A list of its own, sent now: one already on its way was sent before the refusal and can't decide.
        void readHostBots(client, hostKey, {})
      }
    } finally {
      if (sent.get(uid) === mark) {
        sent.delete(uid)
      }
      if (sent.size === 0 && pending.get(key) === sent) {
        pending.delete(key)
      }
      notify()
    }
  }
  const next = (chains.get(key) ?? Promise.resolve()).then(run)
  chains.set(key, next)
  void next.then(() => {
    if (chains.get(key) === next) {
      chains.delete(key)
    }
  })
  return next
}

export function resetPhoneBotItemMarksForTest(): void {
  overlays.clear()
  pending.clear()
  chains.clear()
  unsupported.clear()
  version = 0
  lastIntentSeq = 0
  intentClient = null
}
