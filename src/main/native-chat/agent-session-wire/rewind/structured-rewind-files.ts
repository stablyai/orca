import type { AgentSessionRewindRecord } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindReason } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { persistRewindRecord } from './structured-rewind-record'

/** Verify checkpoint availability, idle workspace, and unlocked index before mutating the provider. */
export async function checkStructuredRewindFilesAvailability(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  itemId: string
): Promise<AgentSessionRewindReason | null> {
  if (!context.rewindCheckpoints) {
    return 'unsupported'
  }
  return context.rewindCheckpoints.preflightRestoreForRewind(sessionId, itemId)
}

export async function persistRefusedStructuredRewind(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  prepared: AgentSessionRewindRecord,
  reason: AgentSessionRewindReason
): Promise<void> {
  const fence = context.deps.store.requireWritableRecord(sessionId).lease.runtimeFence
  await persistRewindRecord(context.deps.store, sessionId, fence, {
    ...prepared,
    phase: 'refused',
    reason
  })
  const currentJournal = context.sessions.get(sessionId)?.journal
  if (currentJournal) {
    context.publish(sessionId, currentJournal)
  }
}

/** Persist provider-succeeded, restore files once in the live call, and record the outcome. */
export async function finalizeStructuredRewindFiles(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  fence: number,
  prepared: AgentSessionRewindRecord,
  restoreFiles: boolean
): Promise<{ filesRestored?: boolean; filesRollbackIncomplete: boolean }> {
  const { store } = context.deps
  await persistRewindRecord(store, sessionId, fence, {
    ...prepared,
    phase: 'provider-succeeded'
  })
  if (!restoreFiles || !context.rewindCheckpoints) {
    return { filesRollbackIncomplete: false }
  }
  const restored = await context.rewindCheckpoints.restoreForRewind(
    sessionId,
    prepared.itemId,
    prepared.operationId
  )
  const filesRollbackIncomplete = !restored.ok && restored.rollbackIncomplete === true
  await persistRewindRecord(store, sessionId, fence, {
    ...prepared,
    phase: 'provider-succeeded',
    filesRestored: restored.ok,
    ...(filesRollbackIncomplete ? { filesRollbackIncomplete: true } : {})
  })
  return {
    filesRestored: restored.ok,
    filesRollbackIncomplete
  }
}
