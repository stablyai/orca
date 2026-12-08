// Where a new bot request sits in its chain, kept on its record for tracing: a turn a request woke
// continues that request's chain.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotActingTurn } from '../../../../../bots/bot-request-asker'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { createChatOrcaSessionIdResolver } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'

export type BotRequestChain = {
  /** The new request's hop: 1 from a person's turn, one past the deepest request that woke the turn. */
  depth: number
  /** The chain's key, its first waking request's; null for a send no turn names, which starts its own. */
  rootKey: string | null
  /** The sending turn, which with a send's target and text names that send; null when no turn does. */
  turnKey: string | null
}

/** Read from Orca's records of the waking requests, never from the sender's text. */
export function botRequestChain(
  db: OrchestrationDb,
  sessionId: string | null,
  turn: Pick<BotActingTurn, 'rootItemId' | 'requestIds'>
): BotRequestChain {
  const turnKey = sessionId && turn.rootItemId ? `${sessionId}:${turn.rootItemId}` : null
  const parents = turn.requestIds.flatMap((id) => {
    const row = db.getBotRequest(id)
    return row ? [row] : []
  })
  if (parents.length === 0) {
    return { depth: 1, rootKey: turnKey, turnKey }
  }
  return {
    depth: Math.max(...parents.map((row) => row.depth)) + 1,
    rootKey: parents[0].root_key,
    turnKey
  }
}

/** One send: from this turn, to the chat it lands in, of this kind, with this text and its images.
 *  Naming the bot reaches its Home Chat, so naming that chat's id is the same send, even once a first
 *  send has started it. Chats are keyed by their /clear root, so each spelling of one chat is the same
 *  send. */
export function botRequestSendKey(
  turnKey: string,
  bot: Pick<Bot, 'id' | 'chatSessionId'>,
  chat: string | null,
  purpose: string,
  text: { subject: string; body?: string | null },
  /** Image identities from `botRequestAttachmentIdentity`: a re-sent image is the same send, a
   *  different screenshot is not. Absent leaves the key exactly as file-less sends have always had. */
  images?: readonly string[]
): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([text.subject, text.body ?? '', ...(images?.length ? [images] : [])]))
    .digest('hex')
  const root = createChatOrcaSessionIdResolver()
  const landsIn = chat === null ? null : root(chat)
  const home = bot.chatSessionId === null ? null : root(bot.chatSessionId)
  return JSON.stringify([turnKey, bot.id, purpose, digest, landsIn === home ? null : landsIn])
}

/** What an attachment adds to a send key: its bytes' digest, since every store copy mints a fresh
 *  path, which would make a re-sent image look like a new send. Unreadable bytes fall back to the
 *  path rather than failing the send. */
export async function botRequestAttachmentIdentity(
  images: readonly string[] | undefined
): Promise<string[]> {
  if (!images?.length) {
    return []
  }
  return Promise.all(
    images.map(async (path) => {
      try {
        return createHash('sha256')
          .update(await readFile(path))
          .digest('hex')
      } catch {
        return path
      }
    })
  )
}
