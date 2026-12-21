import type { StructuredQuestionReader } from '../../push/notifications/structured-question-recovery'
import type { OpenedAgentSessionRecordStore } from '../records/agent-session-record-store-slot'
import type { RuntimeMobileNotificationController } from '../../push/notifications/runtime-mobile-notification-controller'
import { structuredAgentSessionAwaitsAnswer } from '../../../../shared/agent-session/view/structured-agent-session-async-questions'

const owners = new WeakMap<
  RuntimeMobileNotificationController,
  [OpenedAgentSessionRecordStore['store'], StructuredQuestionReader]
>()

/** Serving opens even an empty saved ledger, so interrupted deletion needs no chat host. */
export function recoverStructuredSessionQuestions(
  controller: RuntimeMobileNotificationController,
  { store, journalDatabase }: OpenedAgentSessionRecordStore
): void {
  if (journalDatabase.isClosed) {
    return
  }
  const [previousStore, previousReader] = owners.get(controller) ?? []
  if (previousStore === store && previousReader) {
    controller.recoverStructuredQuestions(previousReader)
    return
  }
  let stop: () => void = () => {}
  const reader: StructuredQuestionReader = async (sessionId, signal) => {
    if (journalDatabase.isClosed) {
      stop()
      return undefined
    }
    const record = store.getConversation(sessionId)
    if (!record || store.isSessionUnreadable(sessionId)) {
      return store.isSessionUnreadable(sessionId) ? undefined : null
    }
    const result = await journalDatabase.readers
      .point(
        {
          sessionId,
          operation: { kind: 'status-state', currentFence: record.currentFence }
        },
        { signal }
      )
      .finally(() => {
        if (journalDatabase.isClosed) {
          stop()
        }
      })
    if (result.kind !== 'status-state') {
      return undefined
    }
    const current = store.getConversation(sessionId)
    if (!current || store.isSessionUnreadable(sessionId)) {
      return store.isSessionUnreadable(sessionId) ? undefined : null
    }
    const question = result.status.summary.openAsyncQuestion
    return {
      scope: current.location,
      questionId: structuredAgentSessionAwaitsAnswer(question, current.asyncQuestionsSkippedThrough)
        ? question!.itemId
        : null
    }
  }
  owners.set(controller, [store, reader])
  stop = controller.recoverStructuredQuestions(reader)
}
