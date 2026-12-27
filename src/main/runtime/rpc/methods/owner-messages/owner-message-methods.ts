// `ownerMessages.*`: an agent's questions and notes for its owner, and the owner's own reads of them in Activity.
import {
  OwnerMessagesAdd,
  OwnerMessagesList,
  OwnerMessagesOwnerClear,
  OwnerMessagesRemove
} from '#shared/rpc-contract/owner-messages/owner-messages-params'
import type { OwnerMessageAuthor } from '../../../orchestration/db/owner-messages/owner-message-store'
import {
  createCanonicalSessionPaneResolver,
  readAgentSessionRecordStore
} from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../../core'
import { ownerOnly } from '../bots/access/caller-gates'
import { authorAgentOf } from './owner-message-author-agent'

const CALLERS = { phone: 'refused', teammate: 'refused' } as const
const OWNER_ONLY = 'Only your owner reads and clears these, in Orca.'
const AGENTS_ONLY =
  'Only an agent that Orca started in a terminal pane or chat can write to its owner. Run this from inside that agent, not from a plain shell.'

/** The agent the host verified, never a name the request carries. */
function authorOf(context: RpcContext): OwnerMessageAuthor {
  const session = sessionCallerOf(context.orchestrationCaller)
  if (session) {
    return {
      worktreeId: session.workspaceId,
      paneKey: session.paneKey,
      orcaSessionId: session.orcaSessionId
    }
  }
  const terminal = context.runtime.verifyOrchestrationCompatibilityCaller(
    context.orchestrationCompatibilityEvidence,
    { currentRuntimeLaunchSufficient: true }
  )
  if (!terminal) {
    throw new InvalidArgumentError(AGENTS_ONLY)
  }
  return {
    worktreeId: context.runtime.getTerminalWorktreeIdForPaneKey(terminal.paneKey),
    paneKey: terminal.paneKey,
    orcaSessionId: null
  }
}

export const OWNER_MESSAGE_METHODS = [
  defineMethod({
    name: 'ownerMessages.add',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesAdd,
    handler: ({ kind, title, body }, context) => {
      const author = authorOf(context)
      const settings = context.runtime.requireStore().getSettings()
      if (settings.experimentalAppRail !== true || settings.experimentalActivityCenter !== true) {
        throw new OrchestrationError(
          'activity_off',
          `Your owner has Activity turned off, so nobody would see this ${kind}. Tell them in your reply instead.`,
          { effectsApplied: false }
        )
      }
      const writer = authorAgentOf(context.runtime, author)
      const message = context.runtime.getOrchestrationDb().ownerMessages.add(author, {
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
    handler: ({ kind }, context) => ({
      messages: context.runtime
        .getOrchestrationDb()
        .ownerMessages.listOpenOf(authorOf(context), kind)
    })
  }),
  defineMethod({
    name: 'ownerMessages.remove',
    ...notShared('workspace'),
    callers: CALLERS,
    params: OwnerMessagesRemove,
    handler: ({ kind, id }, context) => {
      const { ownerMessages } = context.runtime.getOrchestrationDb()
      // Another agent's message reads as absent.
      const own = ownerMessages.listOpenOf(authorOf(context), kind).some((open) => open.id === id)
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
    handler: ({ id }, context) => {
      ownerOnly(context, OWNER_ONLY)
      if (context.runtime.getExistingOrchestrationDb()?.ownerMessages.close(id, 'owner')) {
        context.runtime.parts.mail.notifyOwnerMessagesChanged()
      }
      return { id }
    }
  })
]
