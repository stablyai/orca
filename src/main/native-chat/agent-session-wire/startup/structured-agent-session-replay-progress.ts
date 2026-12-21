import { isQueuedAgentJournalSubmission } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import type { StructuredAgentSessionEndedChild } from '../host/structured-agent-session-host-types'
import { endedProviderRelayCursor } from '../../../provider-relay/provider-relay-ended-cursor'
import type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'
import type { StructuredAgentSessionAttachLock } from '../acquisition/structured-agent-session-attach-lock'

export type ReplayProgress = {
  submissionId: string
  cursor: string
  ending: StructuredAgentSessionEndedChild
  stopWatching?: () => void
}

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
  const observed = record ? await lock.wait(endedProviderRelayCursor(record)) : null
  const cursor = observed?.cursor ?? null
  const stalled = await lock.commit(async () => {
    if (
      context.sessions.get(sessionId) !== session ||
      session.child ||
      session.lastEndedChild !== ended
    ) {
      return false
    }
    const previous = session.replayProgress
    previous?.stopWatching?.()
    const stalled =
      cursor !== null &&
      previous?.submissionId === submissionId &&
      previous.cursor === cursor &&
      previous.ending !== ended
    if (!stalled && cursor !== null) {
      session.replayProgress = { submissionId, cursor, ending: ended }
    } else if (cursor === null && previous?.submissionId === submissionId) {
      previous.ending = ended
    }
    return stalled
  })
  const previous = session.replayProgress
  if (!stalled || !observed || !previous) {
    return false
  }
  const current = () =>
    context.sessions.get(sessionId) === session &&
    session.replayProgress === previous &&
    session.lastEndedChild === ended &&
    !session.child
  let stopRelay = () => {}
  let stopJournal = () => {}
  let stopped = false
  const stop = () => {
    if (stopped) {
      return
    }
    stopped = true
    stopRelay()
    stopJournal()
    if (previous.stopWatching === stop) {
      previous.stopWatching = undefined
    }
  }
  const wake = () => {
    stop()
    if (current()) {
      context.wakeDelivery?.(sessionId)
    }
  }
  previous.stopWatching = stop
  stopJournal = context.sessions.observeConversationPublications(sessionId, {
    next: (hint) => {
      if (!current() || hint.kind === 'detach' || hint.kind === 'end') {
        stop()
        return
      }
      if (hint.kind === 'commit' && hint.commit?.inputChanged) {
        void context
          .serialize(sessionId, async () => {
            const entry = await session.journal.reads.submission(submissionId)
            if (!current() || !entry || !isQueuedAgentJournalSubmission(entry)) {
              stop()
            }
          })
          .catch(stop)
      }
    },
    error: stop
  })
  if (stopped) {
    stopJournal()
    return false
  }
  const watch = observed.watch(wake)
  stopRelay = watch.stop
  try {
    const ready = await lock.wait(watch.ready)
    return await lock.commit(async () => {
      const entry =
        ready && !stopped && current()
          ? await session.journal.reads.submission(submissionId)
          : undefined
      if (ready && !stopped && current()) {
        if (!entry || !isQueuedAgentJournalSubmission(entry)) {
          stop()
        }
        return true
      }
      stop()
      if (current()) {
        previous.ending = ended
      }
      return false
    })
  } catch (error) {
    stop()
    throw error
  }
}
