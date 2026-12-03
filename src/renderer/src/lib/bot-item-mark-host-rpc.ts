// One `bots.items.owner.mark` call to a bot's host: what came of it, and how this window adopts the host's
// answer once the send lands.
import { callBotRpc } from '@/lib/bot-hosts'
import {
  readBots,
  subscribeToBotChanges,
  subscribeToBotListReads
} from '@/lib/bot-catalog-snapshot'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { Bot } from '../../../shared/bot-types'
import { clearOwnBotItemReads, noteAnsweredBotItemMark } from './bot-item-mark-wire'
import {
  botItemActivityMarkBotKey,
  botItemActivityMarkKey,
  normalizeBotItemActivityMark,
  sameBotItemActivityMark as sameMark,
  type BotItemActivityMark
} from '../../../shared/bots/bot-item-activity-marks'

type Marks = Readonly<Record<string, BotItemActivityMark>>
type BotOnHost = Pick<Bot, 'id' | 'hostId'>

/** The host's marks for a bot's items after one send, by uid, and the uids that send carried. */
export type BotMarkAnswer = { uids: readonly string[]; marks: ReadonlyMap<string, unknown> }

/** Adopted answers by mark key, each with the bot list's (older) mark it holds over. */
const answerHolds = new Map<string, BotItemActivityMark | undefined>()

/**
 * `answered` carries the host's marks after its merge of what was sent (null from a host that sends none back);
 * `unsupported` is a host without the method; `refused` a host that answered with an error resending can't
 * change; `failed` a send that never got an answer, worth retrying.
 */
export type BotMarkSendOutcome =
  | { kind: 'answered'; answer: BotMarkAnswer | null }
  | { kind: 'unsupported' | 'refused' | 'failed' }

export async function sendBotItemMarks(
  bot: BotOnHost,
  marks: Readonly<Record<string, BotItemActivityMark | null>>
): Promise<BotMarkSendOutcome> {
  try {
    const result = await callBotRpc<unknown>(
      bot,
      'bots.items.owner.mark',
      { botId: bot.id, marks },
      { background: true }
    )
    const answered = answeredMarks(result)
    return {
      kind: 'answered',
      answer: answered && { uids: Object.keys(marks), marks: answered }
    }
  } catch (error) {
    if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
      return { kind: 'unsupported' }
    }
    if (error instanceof RuntimeRpcCallError) {
      // The host answered (a deleted bot, a rejected mark): resending can't change that.
      console.warn('[bots] items: the host refused Activity marks; dropped', error)
      return { kind: 'refused' }
    }
    console.warn('[bots] items: saving Activity marks on the host failed; retrying', error)
    return { kind: 'failed' }
  }
}

function answeredMarks(result: unknown): ReadonlyMap<string, unknown> | null {
  if (result === null || typeof result !== 'object' || !('marks' in result)) {
    return null
  }
  const { marks } = result
  return marks !== null && typeof marks === 'object' && !Array.isArray(marks)
    ? new Map(Object.entries(marks))
    : null
}

/** The bot's host marks as its last list read gave them; undefined for a bot not listed or a host without them. */
function listedHostMarks(bot: BotOnHost): Marks | undefined {
  return readBots().find((listed) => listed.id === bot.id && listed.hostId === bot.hostId)
    ?.itemActivityMarks
}

/**
 * The store patch adopting the host's merge of the items a send carried. A merge that changes nothing (an unread
 * on a row another device cleared) writes nothing, so no bot list read would ever undo this window's edit. A
 * key edited again meanwhile keeps that edit. Bot list reads are held back while a send is out, so the answer is
 * the newest the window has; it holds over a list that says otherwise until a read lands (`isAnswerHeld`).
 */
export function answeredMarksPatch(
  bot: BotOnHost,
  /** Each part of the send; only an answer with the host's marks is adopted. */
  outcomes: readonly BotMarkSendOutcome[],
  context: { current: Marks; isProtected: (key: string) => boolean }
): Record<string, BotItemActivityMark | null> {
  const patch: Record<string, BotItemActivityMark | null> = {}
  const listed = listedHostMarks(bot)
  if (listed === undefined) {
    return patch
  }
  for (const outcome of outcomes) {
    const answer = outcome.kind === 'answered' ? outcome.answer : null
    for (const uid of answer?.uids ?? []) {
      const key = botItemActivityMarkKey(bot.hostId, bot.id, uid)
      if (context.isProtected(key)) {
        continue
      }
      const host = normalizeBotItemActivityMark(answer?.marks.get(uid)) ?? undefined
      noteAnsweredBotItemMark(key, host)
      if (sameMark(listed[uid], host)) {
        answerHolds.delete(key)
      } else {
        answerHolds.set(key, listed[uid])
      }
      if (!sameMark(context.current[key], host)) {
        patch[key] = host ?? null
      }
    }
  }
  return patch
}

/**
 * Whether an adopted answer still stands over the bot list's mark for the key: until a list read lands after
 * it, the list holds the mark from before the send, and a notice that changes something else (Needs you
 * counts) replays it. A list that moved ends the hold, as does any read that lands (`retireAnswerHolds`).
 */
export function isAnswerHeld(key: string, listed: BotItemActivityMark | undefined): boolean {
  if (!answerHolds.has(key)) {
    return false
  }
  if (sameMark(listed, answerHolds.get(key))) {
    return true
  }
  answerHolds.delete(key)
  return false
}

/** Ends the holds on a host whose bot list read landed, changed or not, and on bots no longer listed. */
function retireAnswerHolds(readHostId?: string): void {
  if (answerHolds.size === 0) {
    return
  }
  const listedBots = new Set(readBots().map((bot) => `${bot.hostId}\u0000${bot.id}`))
  for (const key of answerHolds.keys()) {
    if (key.startsWith(`${readHostId}\u0000`) || !listedBots.has(botItemActivityMarkBotKey(key))) {
      answerHolds.delete(key)
    }
  }
}

/**
 * Calls `adopt` as the bot lists change and as each list read lands, even one that changes nothing in them:
 * that read decides the answers held over the list. Returns the stop.
 */
export function followBotHostMarks(adopt: () => void): () => void {
  const stopChanges = subscribeToBotChanges(() => {
    retireAnswerHolds()
    adopt()
  })
  const stopReads = subscribeToBotListReads((hostId) => {
    retireAnswerHolds(hostId)
    adopt()
  })
  return () => {
    stopChanges()
    stopReads()
  }
}

/** The adopted answers still held, for tests. */
export function countAnswerHolds(): number {
  return answerHolds.size
}

/** Forgets every answer held and read of this window's own, as syncing stops. */
export function resetBotItemMarkSends(): void {
  answerHolds.clear()
  clearOwnBotItemReads()
}
