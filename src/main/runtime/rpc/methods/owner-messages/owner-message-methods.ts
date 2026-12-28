// `ownerMessages.*`: an agent's questions and notes for its owner, and the owner's own reads of them in Activity.
import {
  OwnerMessagesAdd,
  OwnerMessagesList,
  OwnerMessagesOwnerClear,
  OwnerMessagesRemove
} from '#shared/rpc-contract/owner-messages/owner-messages-params'
import {
  createCanonicalSessionPaneResolver,
  readAgentSessionRecordStore
} from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { defineMethod, notShared } from '../../core'
import { ownerOnly } from '../bots/access/caller-gates'
import { authorAgentOf } from './owner-message-author-agent'
import { authorOf } from './owner-message-author'

const CALLERS = { phone: 'refused', teammate: 'refused' } as const
const OWNER_ONLY = 'Only your owner reads and clears these, in Orca.'

export const OWNER_MESSAGE_METHODS = [
  defineMethod({
    name: 'ownerMessages.add',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesAdd,
    handler: async ({ kind, title, body, callerProcessId }, context) => {
      const author = await authorOf(context, callerProcessId)
      const settings = context.runtime.parts.host.requireStore().getSettings()
      if (settings.experimentalAppRail !== true || settings.experimentalActivityCenter !== true) {
        throw new OrchestrationError(
          'activity_off',
          `Your owner has Activity turned off, so nobody would see this ${kind}. Tell them in your reply instead.`,
          { effectsApplied: false }
        )
      }
      const writer = authorAgentOf(context.runtime, author)
      const message = context.runtime.parts.orchestration
        .getOrchestrationDb()
        .ownerMessages.add(author, {
          kind,
          title,
          // A body file written on Windows reads the same as any other.
          body: (body ?? '').replace(/\r\n?/g, '\n'),
          ...writer
        })
      context.runtime.parts.mail.notifyOwnerMessagesChanged()
      return { message }
    }
  }),
  defineMethod({
    name: 'ownerMessages.list',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesList,
    handler: async ({ kind, callerProcessId }, context) => {
      const author = await authorOf(context, callerProcessId)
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
      const author = await authorOf(context, callerProcessId)
      const { ownerMessages } = context.runtime.parts.orchestration.getOrchestrationDb()
      // Another agent's message reads as absent.
      const own = ownerMessages.listOpenOf(author, kind).some((open) => open.id === id)
      if (!own || !ownerMessages.close(id, 'agent')) {
        throw new OrchestrationError(
          'owner_message_not_found',
          `No open ${kind} ${id} of yours was found; your owner may have cleared it.`,
          { effectsApplied: false }
        )
      }
      context.runtime.parts.mail.notifyOwnerMessagesChanged()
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
      // Never creates the database: a host no agent wrote on has nothing to list.
      const messages =
        context.runtime.parts.orchestration
          .getExistingOrchestrationDb()
          ?.ownerMessages.listOpen() ?? []
      // A chat's row and tab follow the session running it now, which /clear replaces.
      const chatPane = createCanonicalSessionPaneResolver(readAgentSessionRecordStore())
      return {
        messages: messages.map((message) =>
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
    handler: ({ id }, context) => {
      ownerOnly(context, OWNER_ONLY)
      if (
        context.runtime.parts.orchestration
          .getExistingOrchestrationDb()
          ?.ownerMessages.close(id, 'owner')
      ) {
        context.runtime.parts.mail.notifyOwnerMessagesChanged()
      }
      return { id }
    }
  })
]
