import { endedProviderRelayCursor } from '../../../provider-relay/provider-relay-ended-cursor'
import type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'
import type { StructuredAgentSessionAttachLock } from '../acquisition/structured-agent-session-attach-lock'

export async function stalledStructuredAgentReplay(
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  submissionId: string | undefined,
  lock: StructuredAgentSessionAttachLock
): Promise<boolean> {
  const session = context.sessions.get(sessionId)
  const ended = session?.lastEndedChild
  if (
    !submissionId ||
    !session ||
    session.child ||
    !ended?.endedBeforeAcquire ||
    ended.startedFor !== submissionId
  ) {
    return false
  }
  const record = context.deps.store.getRecord(sessionId)
  const cursor = record ? await lock.wait(endedProviderRelayCursor(record)) : null
  return lock.commit(async () => {
    if (
      context.sessions.get(sessionId) !== session ||
      session.child ||
      session.lastEndedChild !== ended
    ) {
      return false
    }
    const previous = session.replayProgress
    if (cursor !== null) {
      session.replayProgress = { submissionId, cursor }
    }
    return cursor !== null && previous?.submissionId === submissionId && previous.cursor === cursor
  })
}
