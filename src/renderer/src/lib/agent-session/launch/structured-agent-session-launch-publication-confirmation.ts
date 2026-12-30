import { settleStructuredAgentSessionSendsFromJournal } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender'
import { recoverPublishedSessionReceipt } from './structured-agent-session-launch-recovery'
import { publishStructuredLaunchCreateOptions } from './structured-agent-session-launch-create-message'
import { trackLaunchSettlement } from './structured-agent-session-launch-outcome-tracking'
import { trackStructuredLaunchConfirmationDeadline } from './structured-agent-session-launch-prompt-outcome'
import { restorePersistedStructuredLaunchState } from './structured-agent-session-launch-reload'
import {
  getStructuredLaunchStateBySessionId,
  notifyStructuredLaunchListeners
} from './structured-agent-session-launch-state-store'

/** A tab proves the chat exists; its journal must also confirm the immutable opening message. */
export function confirmStructuredLaunchFirstMessagePublication(
  worktreeId: string,
  sessionId: string
): void {
  const state =
    getStructuredLaunchStateBySessionId(sessionId) ??
    restorePersistedStructuredLaunchState(worktreeId, sessionId)
  if (!state || state.callers.outcome === 'pending' || state.cancelled) {
    return
  }
  if (state.intent.params.firstMessage) {
    // A limited history page is observation only; absence cannot authorize create replay.
    void recoverPublishedSessionReceipt(state)
      .then((receipt) => {
        if (!state.cancelled && receipt.firstMessage) {
          settleStructuredAgentSessionSendsFromJournal(
            sessionId,
            [receipt.firstMessage],
            [],
            receipt.cursor
          )
        }
      })
      .catch(() => {})
    return
  }
  const attempt = state.promise
  // The attempt keeps its Retry until the host's history shows the chat.
  void recoverPublishedSessionReceipt(state)
    .then((receipt) => {
      if (state.cancelled || state.promise !== attempt) {
        return
      }
      state.hostListed = true
      state.callers.outcome = 'pending'
      state.visibilityUnknown = false
      state.promise = Promise.resolve(receipt)
        .then((recovered) => publishStructuredLaunchCreateOptions(state, recovered))
        .catch((error: unknown) => {
          state.visibilityUnknown = true
          throw error
        })
      trackLaunchSettlement(state, state.promise)
      trackStructuredLaunchConfirmationDeadline(state, state.promise)
      notifyStructuredLaunchListeners(sessionId)
    })
    .catch(() => {})
}
