// Requests for a bot's soul or memory on its host, for its owner and its team's admins; anybody else, and
// an older host, has none.
import * as z from 'zod'
import type { BotWishPage } from '../../../../src/shared/bots/wishes/bot-wish'
import type { BotWishAnswer } from '../../../../src/shared/bots/wishes/bot-wish-card'
import { salvagingArray } from '../../../../src/shared/validation/zod-salvage'
import { readHostMethodReply } from '../../host-screen/sidebar-feed/host-sidebar-feed-operations'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'

const wishList = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.wishes.list-or-skip',
    method: 'bots.wishes.list',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-wishes', salvagingArray(z.looseObject({ id: z.string() })))
  })
)

const wishShow = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.wishes.show',
    method: 'bots.wishes.show',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'bot-wish',
      z.object({
        id: z.string(),
        botId: z.string(),
        file: z.enum(['soul', 'memory']),
        title: z.string(),
        why: z.string(),
        askedBy: z.string().nullable(),
        createdAt: z.number(),
        status: z.enum(['open', 'told', 'saving', 'approved', 'declined']),
        fit: z.enum(['fits', 'there', 'changed', 'unread']).optional(),
        edits: z.array(z.object({ old: z.string(), next: z.string() })),
        today: z.object({ line: z.string(), askedBy: z.string().nullable() }).optional(),
        text: z.object({ before: z.string(), after: z.string() }).optional(),
        mark: z.string().optional()
      })
    )
  })
)

const answered = () => rpcResultVariant('bot-wish-answered', z.unknown())
const wishDecide = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.wishes.decide',
    method: 'bots.wishes.decide',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: answered()
  })
)
const wishSay = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.wishes.say',
    method: 'bots.wishes.say',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: answered()
  })
)

/** Decided or taken back meanwhile, or not this person's to decide any more. */
const isGone = (reply: RpcResponse): boolean =>
  !reply.ok && (reply.error.code === 'not_found' || reply.error.code === 'forbidden')

/** The bot's requests nobody has decided, each as its page has it, in `last` when it can't be read now; null
 *  when the list can't. */
export async function readBotWishes(
  client: RpcClient,
  botId: string,
  last: readonly BotWishPage[]
): Promise<readonly BotWishPage[] | null> {
  try {
    const reply = await wishList.request(client, { botId })
    const read = readHostMethodReply(reply, wishList.interpret)
    if (read.kind !== 'answered') {
      return read.kind === 'unavailable' || isGone(reply) ? [] : null
    }
    const pages = await Promise.all(
      read.value.map(async ({ id }) => {
        try {
          const shown = await wishShow.request(client, { botId, id })
          return isGone(shown) ? undefined : wishShow.interpret(shown)
        } catch {
          return last.find((page) => page.id === id)
        }
      })
    )
    // One may be decided elsewhere since the list was read.
    return pages.flatMap((page) =>
      !page || page.status === 'approved' || page.status === 'declined' ? [] : page
    )
  } catch {
    return null
  }
}

/** Sends an answer to exactly the page that was seen; throws the host's words when it takes none. */
export async function answerBotWish(
  client: RpcClient,
  { botId, id, mark = '' }: BotWishPage,
  answer: BotWishAnswer | { words: string }
): Promise<void> {
  const seen = { botId, id, mark }
  if (answer === 'yes' || answer === 'no') {
    wishDecide.interpret(
      await wishDecide.request(
        client,
        { ...seen, yes: answer === 'yes' },
        { failWhenDisconnected: true }
      )
    )
  } else {
    const words = answer === 'both' ? null : answer.words
    wishSay.interpret(
      await wishSay.request(client, { ...seen, words }, { failWhenDisconnected: true })
    )
  }
}
