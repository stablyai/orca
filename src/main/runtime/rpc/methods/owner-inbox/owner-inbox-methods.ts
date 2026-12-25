// `questions.*` and `inbox.*`: what an agent session asks its owner, and what the owner's Orca answers. The
// agent's calls act on its own entries as the session the host verified; the owner's are buttons in Orca.
import {
  InboxOwnerAnswer,
  InboxOwnerDismiss,
  InboxOwnerList
} from '../../../../../shared/rpc-contract/owner-inbox-params'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { defineMethod, notShared } from '../../core'
import { ownerOnly } from '../bots-caller-gates'
import { answerQuestionAndMailAsker } from './owner-inbox-answer-delivery'
import { changed, OWNER_INBOX_AGENT_METHODS } from './owner-inbox-agent-methods'
import { OWNER_INBOX_OPEN_COUNT_METHODS } from './owner-inbox-open-counts-method'

const OWNER_ONLY = 'Only your owner answers questions, in Orca.'
const EMPTY_LIST = { feed: [] }

export const OWNER_INBOX_METHODS = [
  ...OWNER_INBOX_AGENT_METHODS,
  ...OWNER_INBOX_OPEN_COUNT_METHODS,
  defineMethod({
    name: 'inbox.owner.answer',
    ...notShared('workspace'),
    params: InboxOwnerAnswer,
    handler: (params, context) => {
      ownerOnly(context, OWNER_ONLY)
      const existing = context.runtime.getOrchestrationDb().getOwnerInboxEntry(params.id)
      if (!existing || existing.kind !== 'question') {
        throw new OrchestrationError('question_not_found', `No question ${params.id} was found.`, {
          effectsApplied: false
        })
      }
      const { entry, first } = answerQuestionAndMailAsker(
        context.runtime,
        existing,
        params.text,
        params.revision
      )
      return { question: first ? changed(context, entry) : entry }
    }
  }),
  defineMethod({
    name: 'inbox.owner.dismiss',
    ...notShared('workspace'),
    params: InboxOwnerDismiss,
    handler: (params, context) => {
      ownerOnly(context, OWNER_ONLY)
      const { entry, changed: dismissed } = context.runtime
        .getOrchestrationDb()
        .dismissOwnerInboxQuestion(params.id, params.revision)
      return { question: dismissed ? changed(context, entry) : entry }
    }
  }),
  defineMethod({
    name: 'inbox.owner.list',
    ...notShared('workspace'),
    params: InboxOwnerList,
    handler: (params, context) => {
      ownerOnly(context, OWNER_ONLY)
      // A read opens no database: a host no agent ever wrote to starts no orchestration services for a badge.
      const db = context.runtime.getExistingOrchestrationDb()
      if (!db) {
        return EMPTY_LIST
      }
      return db.listOwnerInbox(params)
    }
  })
]
