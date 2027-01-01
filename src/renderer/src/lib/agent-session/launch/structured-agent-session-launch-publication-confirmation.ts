import { settleStructuredAgentSessionSendsFromJournal } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender'
import { recoverPublishedSessionReceipt } from './structured-agent-session-launch-recovery'
import { publishStructuredLaunchCreateOptions } from './structured-agent-session-launch-create-message'
import { trackLaunchSettlement } from './structured-agent-session-launch-outcome-tracking'
import { trackStructuredLaunchConfirmationDeadline } from './structured-agent-session-launch-prompt-outcome'
import { restorePersistedStructuredLaunchState } from './structured-agent-session-launch-reload'
import {
  getStructuredLaunchStateBySessionId,
  notifyStructuredLaunchListeners,
  type StructuredLaunchState
} from './structured-agent-session-launch-state-store'

// A chat is asked for its history once at a time, however many listings name it meanwhile.
const confirming = new WeakSet<StructuredLaunchState>()

/** Only the chat's history settles a launch; `listed` when the caller's own listing names its tab. */
export function confirmStructuredLaunchFirstMessagePublication(
  worktreeId: string,
  sessionId: string,
  listed = false
): void {
  const state =
    getStructuredLaunchStateBySessionId(sessionId) ??
    restorePersistedStructuredLaunchState(worktreeId, sessionId)
  if (!state || state.callers.outcome === 'pending' || state.cancelled || confirming.has(state)) {
    return
  }
  confirming.add(state)
  const recovered = recoverPublishedSessionReceipt(state, listed).finally(() =>
    confirming.delete(state)
  )
  if (state.intent.params.firstMessage) {
    // A limited history page is observation only; absence cannot authorize create replay.
    void recovered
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
  void recovered
    .then((receipt) => {
      if (state.cancelled || state.promise !== attempt) {
        return
      }
      state.hostListed = true
      state.callers.outcome = 'pending'
      state.visibilityUnknown = false
      state.promise = Promise.resolve(receipt)
        .then((found) => publishStructuredLaunchCreateOptions(state, found))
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
