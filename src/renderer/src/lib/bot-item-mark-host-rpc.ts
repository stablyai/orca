// One `bots.items.owner.mark` call to a bot's host: what came of it, and how this window adopts the host's
// answer once the send lands.
import { callBotRpc } from '@/lib/bot-hosts'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { Bot } from '../../../shared/bot-types'
import {
  botItemActivityMarkKey,
  normalizeBotItemActivityMark,
  sameBotItemActivityMark as sameMark,
  type BotItemActivityMark
} from '../../../shared/bots/bot-item-activity-marks'

type Marks = Readonly<Record<string, BotItemActivityMark>>
type BotOnHost = Pick<Bot, 'id' | 'hostId'>

/** The host's marks for a bot's items after one send, by uid; the uids it carried; the bot list's as it went. */
export type BotMarkAnswer = {
  uids: readonly string[]
  marks: ReadonlyMap<string, unknown>
  listedAtSend: Marks | undefined
}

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
  const listedAtSend = listedHostMarks(bot)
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
      answer: answered && { uids: Object.keys(marks), marks: answered, listedAtSend }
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
 * key edited again meanwhile keeps that edit; one the bot list moved since the send takes the list's, which
 * adoption held back while the send was out.
 */
export function answeredMarksPatch(
  bot: BotOnHost,
  answers: readonly BotMarkAnswer[],
  context: {
    current: Marks
    isProtected: (key: string) => boolean
  }
): Record<string, BotItemActivityMark | null> {
  const patch: Record<string, BotItemActivityMark | null> = {}
  const listed = listedHostMarks(bot)
  if (listed === undefined) {
    return patch
  }
  for (const answer of answers) {
    for (const uid of answer.uids) {
      const key = botItemActivityMarkKey(bot.hostId, bot.id, uid)
      if (context.isProtected(key)) {
        continue
      }
      const moved = !sameMark(listed[uid], answer.listedAtSend?.[uid])
      const host = moved ? listed[uid] : normalizeBotItemActivityMark(answer.marks.get(uid))
      if (!sameMark(context.current[key], host ?? undefined)) {
        patch[key] = host ?? null
      }
    }
  }
  return patch
}
