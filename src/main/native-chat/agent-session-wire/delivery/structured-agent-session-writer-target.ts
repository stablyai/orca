import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { agentSessionAccountHomesEqual } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  AgentSessionRefusalError,
  refuseUnclassified
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AttachmentScope } from '../../agent-session-attachments/agent-session-attachment-evidence'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import type { AttachmentSnapshot } from '../../agent-session-journal/queued-messages/journal-attachment-check'
import {
  isWriterConflictCard,
  refuseWriterDestination,
  writerTarget
} from '../../agent-session-journal/queued-messages/journal-writer-intent'
import type { QueuedMessageRow } from '../../agent-session-journal/queued-messages/queued-message-table'
import { isLocalBotQueue } from './structured-agent-session-queued-gate'
import { hasWriterOwner, matchesWriterRevision } from './structured-agent-session-writer-ownership'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-current-work'
import { structuredAgentSessionSendBlock } from '../operations/structured-agent-session-send-preparation'

export type QueuedWriterRetryInput = {
  context: StructuredAgentSessionMutationContext
  journal: SqlAgentSessionJournal
  sessionId: string
  record: AgentSessionRecord | null
  row: QueuedMessageRow
  origin: { hasWriterTarget: boolean; nonBotAtAdmission: boolean }
  work: StructuredAgentSessionCurrentWork
}

export function queuedWriterRetry(args: QueuedWriterRetryInput, picksOtherAgent: boolean) {
  const { context, record, row, work, journal, sessionId } = args
  const returned = row.state === 'returned'
  const writer = returned && isWriterConflictCard(row)
  const bound = writer && args.origin.hasWriterTarget
  const botRetry = bound
    ? hasWriterOwner(journal, context.deps, context.deps.store.getRecord(sessionId))
    : returned && isLocalBotQueue(context.deps, record)
  const ordinary = args.origin.nonBotAtAdmission && !botRetry
  if (writer && !(bound ? botRetry : ordinary)) {
    refuseWriterDestination()
  }
  if (writer && botRetry) {
    const head = record && activeProviderContext(record).head
    if (
      picksOtherAgent ||
      record?.provider !== 'codex' ||
      !head ||
      head.handle.agent !== 'codex' ||
      head.handle.nativeId !== journal.identity.providerHandle?.nativeId ||
      work.working()
    ) {
      return {
        kind: 'refused' as const,
        refusal: refuseUnclassified(
          'agent_session_operation_invalid',
          'Retry this message in the original Codex thread once the current turn has ended.'
        )
      }
    }
  }
  return { kind: 'ready' as const, botRetry }
}

export function writerScope(
  journal: SqlAgentSessionJournal,
  messageId: string,
  record: AgentSessionRecord | null
): AttachmentScope | null {
  const { sessionId, workspaceId, hostId, providerHandle: handle } = journal.identity
  if (
    !record ||
    handle?.agent !== 'codex' ||
    record.provider !== 'codex' ||
    record.sessionId !== sessionId ||
    record.location.workspaceId !== workspaceId ||
    record.location.executionHostId !== hostId ||
    record.location.wslDistro !== null ||
    activeProviderContext(record).head?.handle.nativeId !== handle.nativeId ||
    structuredAgentSessionSendBlock(record)
  ) {
    return null
  }
  const account = record.launchedAccount
  return {
    stateDirectory: journal.stateDirectory,
    sessionId,
    workspaceId,
    hostId,
    messageId,
    epoch: journal.physicalCursor().epoch,
    contextEpoch: journal.cursor().epoch,
    threadId: handle.nativeId,
    accountContext: JSON.stringify([
      account?.route,
      account?.accountId,
      account?.accountHome ?? record.accountHome,
      record.permissionMode
    ])
  }
}

function refuse(message: string): never {
  throw new AgentSessionRefusalError(refuseUnclassified('agent_session_operation_invalid', message))
}

export async function verifyRetryIntent(
  context: StructuredAgentSessionMutationContext,
  journal: SqlAgentSessionJournal,
  key: AttachmentScope,
  { expected, requiresRevision }: { expected: AttachmentSnapshot; requiresRevision?: boolean },
  revision?: string
): Promise<void> {
  // Older clients can retry only when the journal accounts for every revision without an edit.
  if (
    revision === undefined
      ? requiresRevision !== false
      : !matchesWriterRevision(journal, expected.retryRevision, revision)
  ) {
    refuse('The queued message changed. Refresh the conversation and review it before retrying.')
  }
  const record = context.deps.store.getRecord(key.sessionId)
  if (
    !hasWriterOwner(journal, context.deps, record) ||
    !record ||
    !expected.writerTarget ||
    expected.writerTarget !== writerTarget(key)
  ) {
    refuse('Return to the original Codex account and conversation before retrying.')
  }
  // The last run can still name A when the next launch would already select B.
  const selected = await context.deps.launchAccountHome?.(record, 'identity')
  const account = record.launchedAccount
  const selectedKey = context.deps.adapter.launchAccountKey?.(key.sessionId)
  if (
    (selected &&
      !agentSessionAccountHomesEqual(account?.accountHome ?? record.accountHome, selected)) ||
    (selectedKey != null && account?.accountId != null && selectedKey !== account.accountId)
  ) {
    refuse('Return to the original Codex account before retrying.')
  }
}
