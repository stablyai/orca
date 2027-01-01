import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionHostStatusBody,
  agentSessionLinkNoticeId
} from '#shared/agent-session/view/agent-session-host-status-rows'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { recordAgentSessionProviderHandle } from '../../../runtime/agent-session/ownership/agent-session-provider-handle-transition'
import { agentSessionInstructionsContext } from '../../../runtime/agent-session/records/agent-session-instructions-receipt'
import type { AgentSessionRecordCommand } from '../../../runtime/agent-session/records/agent-session-record-command'
import { JournalIndeterminateWriteError } from '../../agent-session-journal/sql-writer/journal-sql-owner-worker'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionProviderOpenResult } from './structured-agent-session-provider-open-contract'
import type { StructuredAgentSessionProviderStartedContext } from './structured-agent-session-provider-started'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import {
  AgentSessionStartFailure,
  agentSessionStartFailure
} from './structured-agent-session-start-failure'
import {
  applyStructuredRewindRecovery,
  readStructuredRewindRecovery,
  type StructuredRewindRecoveryEvidence
} from '../rewind/structured-rewind-recovery'

// What a starting child's open answered, read and recorded before the start is ready.

export type OpenedProvider = StructuredAgentSessionProviderOpenResult & {
  sessionId: string
  fence: number
  acquisitionGeneration: string
}

/** Orca could not record or apply what the open answered; nothing about the agent says retry. */
export function refusedStart(): AgentSessionStartFailure {
  return new AgentSessionStartFailure(
    new Error('Orca could not record what the agent answered at its start'),
    'never',
    agentSessionFailureFact('hostStopped')
  )
}

/** Reconcile uncertain rewind before delivery; persistent uncertainty fails startup with the
 *  adapter's verdict on its read, or as final when Orca's own reading failed. */
export async function readRewindAtStart(
  context: StructuredAgentSessionProviderStartedContext,
  event: OpenedProvider,
  signal?: AbortSignal
): Promise<StructuredRewindRecoveryEvidence | AgentSessionStartFailure> {
  const { sessionId } = event
  const journal = context.sessions.get(sessionId)?.journal
  if (!journal) {
    return null
  }
  try {
    return await readStructuredRewindRecovery(
      context.deps,
      sessionId,
      journal,
      structuredAgentSessionConversationFence(context.deps.store, sessionId),
      context.deps.adapter,
      signal,
      recordWithStartedHandle(context, event)
    )
  } catch (error) {
    rewindRecoveryFailed(context, sessionId, error, signal)
    return agentSessionStartFailure(error)
  }
}

/** Predict the committed handle for rewind cuts; if recording is refused, retain the existing record. */
function recordWithStartedHandle(
  context: StructuredAgentSessionProviderStartedContext,
  { sessionId, fence, link }: OpenedProvider
): AgentSessionRecord | null {
  const record = context.deps.store.getRecord(sessionId)
  try {
    return record && link
      ? recordAgentSessionProviderHandle({ record, fence, link, now: context.now() })
      : record
  } catch {
    return record
  }
}

export async function applyRewindAtStart(
  context: StructuredAgentSessionProviderStartedContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  evidence: StructuredRewindRecoveryEvidence
): Promise<boolean> {
  try {
    await applyStructuredRewindRecovery(
      context.deps,
      sessionId,
      session.journal,
      structuredAgentSessionConversationFence(context.deps.store, sessionId),
      evidence
    )
    return true
  } catch (error) {
    rewindRecoveryFailed(context, sessionId, error)
    return false
  }
}

function rewindRecoveryFailed(
  context: StructuredAgentSessionProviderStartedContext,
  sessionId: string,
  error: unknown,
  signal?: AbortSignal
): void {
  if (!signal?.aborted) {
    context.deps.logger.warn('settling a rewind in doubt at the start failed', {
      scope: 'rewind-recovery',
      sessionId,
      error
    })
  }
}

/** Saves the handle, with the transcript line that explains it when the open gave one. */
async function commitStartedHandle(
  { deps: { store }, sessions }: StructuredAgentSessionProviderStartedContext,
  { sessionId, fence, linkNotice }: OpenedProvider,
  command: Extract<AgentSessionRecordCommand, { kind: 'provider-handle' }>
): Promise<AgentSessionRecord> {
  const journal = linkNotice ? sessions.get(sessionId)?.journal : undefined
  if (!linkNotice || !journal) {
    return store.updateRecord(sessionId, command)
  }
  await journal.appendItem(
    {
      provider: 'orca',
      clientMessageId: agentSessionLinkNoticeId(linkNotice, command.args.link.handle.nativeId)
    },
    // The tone keeps the whole text on phones, which cut an untoned line to one row.
    { ...agentSessionHostStatusBody(linkNotice), tone: 'notice' },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE },
    store.conversationReceipts.providerHandle(sessionId, command)
  )
  const record = store.getRecord(sessionId)
  if (!record) {
    throw new Error('the chat was deleted while its handle was saved')
  }
  return record
}

function journalWriteMayHaveLanded(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (current instanceof JournalIndeterminateWriteError) {
      return true
    }
  }
  return false
}

/** Persist the opened handle before delivery so future starts can resume; false if no handle is proven. */
export async function recordStartedHandle(
  context: StructuredAgentSessionProviderStartedContext,
  event: OpenedProvider
): Promise<boolean> {
  const { store, logger } = context.deps
  const { link } = event
  if (!link) {
    context.deps.turnContext?.openedInstructions?.(event.sessionId, null)
    // Only an already-proven handle permits open without a new link.
    return store.getRecord(event.sessionId)?.lease.provenHandleLinkId != null
  }
  if (event.unsavedCopy?.claim() === false) {
    return false
  }
  try {
    const committed = await commitStartedHandle(context, event, {
      kind: 'provider-handle',
      args: { fence: event.fence, link, now: context.now() },
      launched: context.deps.turnContext?.launchedInstructions?.(event.sessionId) ?? null
    })
    const source = event.promptAfterCompaction
    context.deps.turnContext?.openedInstructions?.(
      event.sessionId,
      source && (link.origin === 'created' || link.origin === 'resumed')
        ? {
            context: agentSessionInstructionsContext(committed),
            source,
            created: link.origin === 'created'
          }
        : null
    )
    // Inherit only a committed new context; a resumed CLI keeps its own later title.
    if (event.newConversation ?? (link.origin === 'created' || link.origin === 'forked')) {
      context.deps.nameProviderConversation?.(committed)
    }
    return true
  } catch (error) {
    logger.warn('recording the handle a started provider answered with failed', {
      scope: 'provider-started-handle',
      sessionId: event.sessionId,
      error
    })
    // A write that may have landed keeps the copy: a stray one is better than a deleted chat.
    if (
      !journalWriteMayHaveLanded(error) &&
      store.getRecord(event.sessionId)?.providerHandleChain.at(-1)?.linkId !== link.linkId
    ) {
      await event.unsavedCopy?.discard()
    }
    return false
  }
}
