import {
  OwnerMessagesAdd,
  OwnerMessagesList,
  OwnerMessagesRemove
} from '#shared/rpc-contract/owner-messages/owner-messages-params'
import { OWNER_MESSAGE_LIMITS } from '#shared/owner-messages/owner-message'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { defineMethod, notShared, type RpcContext } from '../../core'
import { authorOf, writerOf } from './owner-message-author'

const CALLERS = { phone: 'refused', teammate: 'refused' } as const
const { openPerAuthor } = OWNER_MESSAGE_LIMITS

const notFound = (what: string): OrchestrationError =>
  new OrchestrationError(
    'owner_message_not_found',
    `No open ${what} was found; your owner may have cleared it.`,
    { effectsApplied: false }
  )

const storeOf = (context: RpcContext) =>
  context.runtime.parts.orchestration.getOrchestrationDb().ownerMessages

const changed = (context: RpcContext): void =>
  context.runtime.parts.bots.botChangeNotices.ownerMessagesChanged()

export const OWNER_MESSAGE_METHODS = [
  defineMethod({
    name: 'ownerMessages.add',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesAdd,
    handler: async ({ kind, title, body }, context) => {
      const author = await authorOf(context)
      const message = storeOf(context).add(
        author,
        { kind, title, body: body ?? '', ...writerOf(context.runtime, author) },
        openPerAuthor
      )
      if (!message) {
        throw new OrchestrationError(
          'owner_message_limit',
          `You already have ${openPerAuthor} open questions and notes for your owner. Remove the ones that no longer matter, or say the rest in your reply.`,
          { effectsApplied: false }
        )
      }
      changed(context)
      return { message }
    }
  }),
  defineMethod({
    name: 'ownerMessages.list',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesList,
    handler: async ({ kind }, context) => ({
      messages: storeOf(context).listOf(await authorOf(context), kind)
    })
  }),
  defineMethod({
    name: 'ownerMessages.remove',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesRemove,
    handler: async ({ kind, id }, context) => {
      if (!storeOf(context).removeOwn(await authorOf(context), kind, id)) {
        throw notFound(`${kind} ${id} of yours`)
      }
      changed(context)
      return { id }
    }
  })
]
