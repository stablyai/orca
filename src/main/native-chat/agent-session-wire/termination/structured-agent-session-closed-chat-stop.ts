import {
  stopStructuredAgentSessionAgentUnderSerialize,
  type StructuredAgentSessionCloseCause,
  type StructuredAgentSessionLifetimeContext
} from './structured-agent-session-host-lifetime'
import { usageLimitStopWithdrawal } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { readSavedUsageLimitCut } from '../recovery/structured-agent-session-usage-limit-chain'

/** Stops a closed chat's provider. One a person's close ended while it ran did not exit on its own,
 *  so the host hears of it. Call under the session's serialization. */
export async function stopClosedChat(
  context: StructuredAgentSessionLifetimeContext,
  sessionId: string,
  cause: StructuredAgentSessionCloseCause
): Promise<void> {
  const session = context.sessions.get(sessionId)
  const running = session?.child
  await stopStructuredAgentSessionAgentUnderSerialize(context, sessionId, {
    cause: cause === 'worker-release' ? 'evict' : cause
  })
  if (cause === 'worker-release') {
    await withdrawWorkerUsageLimitContinue(context, sessionId)
  }
  const ended = session?.lastEndedChild
  // This close ended a live provider only when both causes are a person's: one that joined another stop did not.
  if (cause === 'user-close' && running && ended?.cause === 'user-close') {
    context.deps.onUserClosedProvider?.({ sessionId, fence: ended.fence })
  }
}

/** Caller holds the session lane so a newer send cannot replace the cut before withdrawal. */
export async function withdrawWorkerUsageLimitContinue(
  { deps, sessions, publishRecordNotes }: StructuredAgentSessionLifetimeContext,
  sessionId: string
): Promise<void> {
  const session = sessions.get(sessionId)
  const cut = await (session
    ? session.journal.reads.usageLimitCut()
    : readSavedUsageLimitCut(deps.journalDatabase, sessionId))
  const withdrawal = usageLimitStopWithdrawal(cut)
  if (withdrawal) {
    await deps.store.cancelUsageLimitContinue(sessionId, withdrawal)
    publishRecordNotes?.(sessionId, withdrawal.turnItemId)
  }
}
