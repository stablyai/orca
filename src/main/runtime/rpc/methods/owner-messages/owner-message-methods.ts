// `ownerMessages.*`: an agent's questions and notes for its owner, and the owner's own reads of them in Activity.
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
import type { OwnerMessage } from '#shared/owner-messages/owner-message'
import { orchestrationReader } from '../../../orchestration/db/reader-worker/orchestration-reader-client'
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
import { authorAgentOf } from './owner-message-author-agent'

const CALLERS = { phone: 'refused', teammate: 'refused' } as const
const OWNER_ONLY = 'Only your owner reads and clears these, in Orca.'

// A body file written on Windows reads the same as any other, so an unchanged one is no new wording.
const fileText = (text: string | undefined): string | undefined => text?.replace(/\r\n?/g, '\n')

function changed(context: RpcContext): void {
  context.runtime.parts.mail.notifyOwnerMessagesChanged()
}

// A chat's row and tab follow the session running it now, which /clear replaces.
function atCurrentPanes<Message extends OwnerMessage>(messages: Message[]): Message[] {
  const chatPane = createCanonicalSessionPaneResolver(readAgentSessionRecordStore())
  return messages.map((message) =>
    message.orcaSessionId === null
      ? message
      : { ...message, paneKey: chatPane(message.orcaSessionId) }
  )
}

export const OWNER_MESSAGE_METHODS = [
  defineMethod({
    name: 'ownerMessages.add',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesAdd,
    handler: async ({ kind, title, body, replies, callerProcessId }, context) => {
      const author = await authorOf(context, callerProcessId)
      if (replies && kind !== 'question') {
        throw new InvalidArgumentError('Only a question takes --option.')
      }
      const settings = context.runtime.parts.host.requireStore().getSettings()
      if (settings.experimentalAppRail !== true || settings.experimentalActivityCenter !== true) {
        throw new OrchestrationError(
          'activity_off',
          `Your owner has Activity turned off, so nobody would see this ${kind}. Tell them in your reply instead.`,
          { effectsApplied: false }
        )
      }
      // An answer goes only to an asker Orca can confirm again, by its launch or its agent process: never
      // to one on a computer Orca reaches through a bridge.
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
        .ownerMessages.add(author, {
          kind,
          title,
          body: fileText(body) ?? '',
          replies,
          ...authorAgentOf(context.runtime, author)
        })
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
      const author = await authorOf(context, callerProcessId)
      if (replies && kind !== 'question') {
        throw new InvalidArgumentError('Only a question takes --option.')
      }
      const message = context.runtime.parts.orchestration
        .getOrchestrationDb()
        .ownerMessages.update(kind, id, author, { title, body: fileText(body), replies })
      changed(context)
      return { message }
    }
  }),
  defineMethod({
    name: 'ownerMessages.list',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesList,
    handler: async ({ kind, all, callerProcessId }, context) => {
      const author = await authorOf(context, callerProcessId)
      const db = context.runtime.parts.orchestration.getOrchestrationDb()
      const messages = db.ownerMessages.listOf(author, kind, all === true)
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
      const author = await authorOf(context, callerProcessId)
      const message = context.runtime.parts.orchestration
        .getOrchestrationDb()
        .ownerMessages.removeOwn(kind, id, author, note)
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
      const messages =
        context.runtime.parts.orchestration
          .getExistingOrchestrationDb()
          ?.ownerMessages.listOpen() ?? []
      return { messages: atCurrentPanes(messages) }
    }
  }),
  defineMethod({
    name: 'ownerMessages.owner.clear',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesOwnerClear,
    handler: ({ id, revision }, context) => {
      ownerOnly(context, OWNER_ONLY)
      const db = context.runtime.parts.orchestration.getExistingOrchestrationDb()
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
