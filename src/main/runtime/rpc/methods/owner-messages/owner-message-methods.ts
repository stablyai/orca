// `ownerMessages.*`: an agent's questions and notes for its owner, and the owner's own reads of them in Activity.
import {
  OwnerMessagesAdd,
  OwnerMessagesList,
  OwnerMessagesOwnerClear,
  OwnerMessagesRemove,
  OwnerMessagesUpdate
} from '#shared/rpc-contract/owner-messages/owner-messages-params'
import {
  createCanonicalSessionPaneResolver,
  readAgentSessionRecordStore
} from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { questionChanged } from '../../../orchestration/db/owner-messages/owner-question-answers'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../../core'
import { ownerOnly } from '../bots/access/caller-gates'
import { authorOf } from './owner-message-author'
import { askerHandleOf } from './owner-question-answer-delivery'
import { OWNER_QUESTION_ANSWER_METHODS } from './owner-question-answer-method'

const CALLERS = { phone: 'refused', teammate: 'refused' } as const
const OWNER_ONLY = 'Only your owner reads and clears these, in Orca.'

function changed(context: RpcContext): void {
  context.runtime.parts.mail.notifyOwnerMessagesChanged()
}

export const OWNER_MESSAGE_METHODS = [
  defineMethod({
    name: 'ownerMessages.add',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesAdd,
    handler: ({ kind, title, body, replies }, context) => {
      const author = authorOf(context)
      if (replies && kind !== 'question') {
        throw new InvalidArgumentError('Only a question takes --option.')
      }
      const settings = context.runtime.requireStore().getSettings()
      if (settings.experimentalAppRail !== true || settings.experimentalActivityCenter !== true) {
        throw new OrchestrationError(
          'activity_off',
          `Your owner has Activity turned off, so nobody would see this ${kind}. Tell them in your reply instead.`,
          { effectsApplied: false }
        )
      }
      // An answer goes only to a launch Orca can confirm again: not to an agent typed into a shell, nor one
      // on a computer Orca reaches through a bridge.
      if (
        kind === 'question' &&
        author.processIncarnation !== null &&
        !askerHandleOf(context.runtime, author)
      ) {
        throw new OrchestrationError(
          'asker_unavailable',
          'Orca cannot confirm this agent as the one it launched in this terminal, so it could never deliver the answer. Ask in your reply instead.',
          { effectsApplied: false }
        )
      }
      const message = context.runtime
        .getOrchestrationDb()
        .ownerMessages.add(author, { kind, title, body: body ?? '', replies })
      changed(context)
      return { message }
    }
  }),
  defineMethod({
    name: 'ownerMessages.update',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesUpdate,
    handler: ({ kind, id, title, body, replies }, context) => {
      const author = authorOf(context)
      if (replies && kind !== 'question') {
        throw new InvalidArgumentError('Only a question takes --option.')
      }
      const message = context.runtime
        .getOrchestrationDb()
        .ownerMessages.update(kind, id, author, { title, body, replies })
      changed(context)
      return { message }
    }
  }),
  defineMethod({
    name: 'ownerMessages.list',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesList,
    handler: ({ kind, all }, context) => ({
      messages: context.runtime
        .getOrchestrationDb()
        .ownerMessages.listOf(authorOf(context), kind, all === true)
    })
  }),
  defineMethod({
    name: 'ownerMessages.remove',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesRemove,
    handler: ({ kind, id, note }, context) => {
      const message = context.runtime
        .getOrchestrationDb()
        .ownerMessages.removeOwn(kind, id, authorOf(context), note)
      changed(context)
      // `id` is what an older CLI prints.
      return { id: message.id, message }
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
      const messages = context.runtime.getExistingOrchestrationDb()?.ownerMessages.listOpen() ?? []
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
    handler: ({ id, revision }, context) => {
      ownerOnly(context, OWNER_ONLY)
      const db = context.runtime.getExistingOrchestrationDb()
      const message = db?.ownerMessages.get(id)
      // Setting aside a question the owner read in an older wording would skip the new one.
      if (
        message?.kind === 'question' &&
        message.state === 'open' &&
        revision !== undefined &&
        message.revision !== revision
      ) {
        throw questionChanged(message)
      }
      if (db?.ownerMessages.closeByOwner(id)) {
        changed(context)
      }
      return { id }
    }
  }),
  ...OWNER_QUESTION_ANSWER_METHODS
]
