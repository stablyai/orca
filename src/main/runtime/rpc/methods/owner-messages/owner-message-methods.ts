import {
  OwnerMessagesAdd,
  OwnerMessagesList,
  OwnerMessagesOwnerArchive,
  OwnerMessagesOwnerArchiveBody,
  OwnerMessagesOwnerClear,
  OwnerMessagesOwnerDeleteArchived,
  OwnerMessagesRemove,
  OwnerMessagesUpdate
} from '#shared/rpc-contract/owner-messages/owner-messages-params'
import { OWNER_MESSAGE_LIMITS, type OwnerMessage } from '#shared/owner-messages/owner-message'
import { orchestrationReader } from '../../../orchestration/db/reader-worker/orchestration-reader-client'
import {
  createCanonicalSessionPaneResolver,
  readAgentSessionRecordStore
} from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../../core'
import { ownerOnly } from '../bots/access/caller-gates'
import { authorOf, writerOf } from './owner-message-author'
import { askerHandleOf } from './owner-question-answer-delivery'
import { OWNER_QUESTION_ANSWER_METHODS } from './owner-question-answer-method'

const CALLERS = { phone: 'refused', teammate: 'refused' } as const
const OWNER_ONLY = 'Only your owner reads and clears these, in Orca.'
const OWNER_LIST_MAX_BYTES = 1_048_576

function changed(context: RpcContext): void {
  context.runtime.parts.events.notifyOwnerMessagesChanged()
}

function atCurrentPanes<Message extends OwnerMessage>(messages: Message[]): Message[] {
  const chatPane = createCanonicalSessionPaneResolver(readAgentSessionRecordStore())
  return messages.map((message) =>
    message.orcaSessionId === null
      ? message
      : { ...message, paneKey: chatPane(message.orcaSessionId) }
  )
}

function refuseRepliesOnNote(kind: OwnerMessage['kind'], replies: unknown): void {
  if (replies && kind !== 'question') {
    throw new InvalidArgumentError('Only a question takes --option.')
  }
}

export const OWNER_MESSAGE_METHODS = [
  defineMethod({
    name: 'ownerMessages.add',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesAdd,
    handler: async ({ kind, title, body, replies, callerProcessId }, context) => {
      refuseRepliesOnNote(kind, replies)
      const verified = await authorOf(context, callerProcessId)
      const { author } = verified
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
      const message = context.runtime.parts.orchestration
        .getOrchestrationDb()
        .ownerMessages.add(
          author,
          { kind, title, body: body ?? '', replies, ...writerOf(context.runtime, verified) },
          OWNER_MESSAGE_LIMITS.openPerAuthor
        )
      if (!message) {
        throw new OrchestrationError(
          'owner_message_limit',
          `You already have ${OWNER_MESSAGE_LIMITS.openPerAuthor} open questions and notes for your owner. Remove the ones that no longer matter, or say the rest in your reply.`,
          { effectsApplied: false }
        )
      }
      changed(context)
      return { message }
    }
  }),
  defineMethod({
    name: 'ownerMessages.update',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesUpdate,
    handler: async ({ kind, id, title, body, replies, callerProcessId }, context) => {
      refuseRepliesOnNote(kind, replies)
      const { author } = await authorOf(context, callerProcessId)
      const updated = context.runtime.parts.orchestration
        .getOrchestrationDb()
        .ownerMessages.update(kind, id, author, { title, body, replies })
      if (updated.changed) {
        changed(context)
      }
      return { message: updated.message }
    }
  }),
  defineMethod({
    name: 'ownerMessages.list',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesList,
    handler: async ({ kind, all, callerProcessId }, context) => {
      const { author } = await authorOf(context, callerProcessId)
      const db = context.runtime.parts.orchestration.getOrchestrationDb()
      const messages = db.ownerMessages.listOf(author, kind, { all: all === true })
      const answered = messages.filter((message) => message.answerText !== null)
      if (answered.length > 0) {
        db.ownerQuestionAnswers.noteRead(answered.map((message) => message.id))
      }
      return { messages }
    }
  }),
  defineMethod({
    name: 'ownerMessages.remove',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesRemove,
    handler: async ({ kind, id, note, callerProcessId }, context) => {
      const { author } = await authorOf(context, callerProcessId)
      const removed = context.runtime.parts.orchestration
        .getOrchestrationDb()
        .ownerMessages.removeOwn(kind, id, author, note)
      if (removed.changed) {
        changed(context)
      }
      return { id: removed.message.id, message: removed.message }
    }
  }),
  defineMethod({
    name: 'ownerMessages.owner.list',
    ...notShared('workspace'),
    callers: CALLERS,
    params: null,
    handler: (_params, context) => {
      ownerOnly(context, OWNER_ONLY)
      const { orchestration } = context.runtime.parts
      const listed = orchestration
        .getExistingOrchestrationDb()
        ?.ownerMessages.listOpen(OWNER_LIST_MAX_BYTES) ?? { messages: [], omitted: 0 }
      orchestration.recheckEndedProcessAskers()
      return { omitted: listed.omitted, messages: atCurrentPanes(listed.messages) }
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
        context.runtime.parts.orchestration
          .getExistingOrchestrationDb()
          ?.ownerMessages.closeByOwner(messages) ?? 0
      if (closed === 0) {
        throw new OrchestrationError(
          'owner_message_not_found',
          'No open message was found in the wording you read; your owner may have cleared it, or its agent changed it.',
          { effectsApplied: false }
        )
      }
      changed(context)
      return { cleared: closed }
    }
  }),
  defineMethod({
    name: 'ownerMessages.owner.archive',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesOwnerArchive,
    handler: async (args, context) => {
      ownerOnly(context, OWNER_ONLY)
      const db = context.runtime.parts.orchestration.getExistingOrchestrationDb()
      if (!db) {
        return { messages: [], truncated: false }
      }
      const archive = await orchestrationReader().read(
        db,
        'ownerMessageArchivePage',
        args,
        context.signal
      )
      return { messages: atCurrentPanes(archive.messages), truncated: archive.truncated }
    }
  }),
  defineMethod({
    name: 'ownerMessages.owner.archiveBody',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesOwnerArchiveBody,
    handler: async (args, context) => {
      ownerOnly(context, OWNER_ONLY)
      const db = context.runtime.parts.orchestration.getExistingOrchestrationDb()
      const body = db
        ? await orchestrationReader().read(db, 'ownerMessageArchiveBody', args, context.signal)
        : null
      return { body }
    }
  }),
  defineMethod({
    name: 'ownerMessages.owner.archiveSources',
    ...notShared('workspace'),
    callers: CALLERS,
    params: null,
    handler: async (_params, context) => {
      ownerOnly(context, OWNER_ONLY)
      const db = context.runtime.parts.orchestration.getExistingOrchestrationDb()
      const sources = db
        ? await orchestrationReader().read(db, 'ownerMessageArchiveSources', {}, context.signal)
        : []
      return { sources }
    }
  }),
  defineMethod({
    name: 'ownerMessages.owner.deleteArchived',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesOwnerDeleteArchived,
    handler: (which, context) => {
      ownerOnly(context, OWNER_ONLY)
      const result = context.runtime.parts.orchestration
        .getExistingOrchestrationDb()
        ?.ownerMessages.deleteArchived(which) ?? { deleted: 0, kept: [] }
      if (result.deleted > 0) {
        changed(context)
      }
      return result
    }
  }),
  ...OWNER_QUESTION_ANSWER_METHODS
]
