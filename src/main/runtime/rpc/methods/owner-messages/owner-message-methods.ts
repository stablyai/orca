import {
  OwnerMessagesAdd,
  OwnerMessagesList,
  OwnerMessagesOwnerClear,
  OwnerMessagesRemove
} from '#shared/rpc-contract/owner-messages/owner-messages-params'
import { OWNER_MESSAGE_LIMITS } from '#shared/owner-messages/owner-message'
import { isActivityInboxEnabled } from '#shared/settings/activity-inbox-enabled'
import {
  createCanonicalSessionPaneResolver,
  readAgentSessionRecordStore
} from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { defineMethod, notShared } from '../../core'
import { ownerOnly } from '../bots/access/caller-gates'
import { authorOf, writerOf } from './owner-message-author'

const CALLERS = { phone: 'refused', teammate: 'refused' } as const
const OWNER_ONLY = 'Only your owner reads and clears these, in Orca.'
const OWNER_LIST_MAX_BYTES = 1_048_576

const notFound = (what: string): OrchestrationError =>
  new OrchestrationError(
    'owner_message_not_found',
    `No open ${what} was found; your owner may have cleared it.`,
    { effectsApplied: false }
  )

export const OWNER_MESSAGE_METHODS = [
  defineMethod({
    name: 'ownerMessages.add',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesAdd,
    handler: async ({ kind, title, body, callerProcessId }, context) => {
      if (!isActivityInboxEnabled(context.runtime.parts.host.requireStore().getSettings())) {
        throw new OrchestrationError(
          'activity_off',
          `Your owner has Activity turned off, so nobody would see this ${kind}. Tell them in your reply instead.`,
          { effectsApplied: false }
        )
      }
      const verified = await authorOf(context, callerProcessId)
      const message = context.runtime.parts.orchestration
        .getOrchestrationDb()
        .ownerMessages.add(
          verified.author,
          { kind, title, body: body ?? '', ...writerOf(context.runtime, verified) },
          OWNER_MESSAGE_LIMITS.openPerAuthor
        )
      if (!message) {
        throw new OrchestrationError(
          'owner_message_limit',
          `You already have ${OWNER_MESSAGE_LIMITS.openPerAuthor} open questions and notes for your owner. Remove the ones that no longer matter, or say the rest in your reply.`,
          { effectsApplied: false }
        )
      }
      context.runtime.parts.events.notifyOwnerMessagesChanged()
      return { message }
    }
  }),
  defineMethod({
    name: 'ownerMessages.list',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesList,
    handler: async ({ kind, callerProcessId }, context) => {
      const { author } = await authorOf(context, callerProcessId)
      return {
        messages: context.runtime.parts.orchestration
          .getOrchestrationDb()
          .ownerMessages.listOpenOf(author, kind)
      }
    }
  }),
  defineMethod({
    name: 'ownerMessages.remove',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesRemove,
    handler: async ({ kind, id, callerProcessId }, context) => {
      const { author } = await authorOf(context, callerProcessId)
      const { ownerMessages } = context.runtime.parts.orchestration.getOrchestrationDb()
      if (!ownerMessages.closeOwn(author, kind, id)) {
        throw notFound(`${kind} ${id} of yours`)
      }
      context.runtime.parts.events.notifyOwnerMessagesChanged()
      return { id }
    }
  }),
  defineMethod({
    name: 'ownerMessages.owner.list',
    ...notShared('workspace'),
    callers: CALLERS,
    params: null,
    handler: (_params, context) => {
      ownerOnly(context, OWNER_ONLY)
      const listed = context.runtime.parts.orchestration
        .getExistingOrchestrationDb()
        ?.ownerMessages.listOpen(OWNER_LIST_MAX_BYTES) ?? { messages: [], omitted: 0 }
      const chatPane = createCanonicalSessionPaneResolver(readAgentSessionRecordStore())
      return {
        omitted: listed.omitted,
        messages: listed.messages.map((message) =>
          message.orcaSessionId === null
            ? message
            : { ...message, paneKey: chatPane(message.orcaSessionId) }
        )
      }
    }
  }),
  defineMethod({
    name: 'ownerMessages.owner.clear',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesOwnerClear,
    handler: ({ messages }, context) => {
      ownerOnly(context, OWNER_ONLY)
      const closed =
        context.runtime.parts.orchestration.getExistingOrchestrationDb()?.ownerMessages.closeOpen(
          messages.map(({ id }) => id),
          'owner'
        ) ?? 0
      if (closed === 0) {
        throw notFound('message')
      }
      context.runtime.parts.events.notifyOwnerMessagesChanged()
      return { cleared: closed }
    }
  })
]
