import {
  QueuedMessageAdmissionUnavailableError,
  QueuedMessageWithdrawnError
} from '../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
import { endpointProfilesRevision } from '../../endpoint-profiles/endpoint-profiles-revision'

// An automation prompt queued behind a chat's turn asks again at its claim whether the chat may still
// take automations: the owner can close its endpoint profile while the turn runs.
type Waiting = { verdict?: { closed: boolean; revision: number }; reading?: number }

const waiting = new Map<string, Waiting>()
const withdrawnForClosedProfile = new Set<string>()

const waitingKey = (sessionId: string, messageId: string) => `${sessionId}\n${messageId}`

export function noteAutomationPromptQueued(sessionId: string, messageId: string): void {
  waiting.set(waitingKey(sessionId, messageId), {})
}

export function forgetAutomationPrompt(sessionId: string, messageId: string): void {
  waiting.delete(waitingKey(sessionId, messageId))
}

/** Claim-time guard. The profile is read asynchronously, so the first claim waits for that read and
 *  the retried claim uses it once; a closed profile withdraws the card. Other cards always pass. */
export function assertQueuedAutomationPromptAllowed(sessionId: string, messageId: string): void {
  const key = waitingKey(sessionId, messageId)
  const entry = waiting.get(key)
  if (!entry) {
    return
  }
  const verdict = entry.verdict?.revision === endpointProfilesRevision() ? entry.verdict : undefined
  entry.verdict = undefined
  if (!verdict) {
    if (entry.reading !== endpointProfilesRevision()) {
      const asked = endpointProfilesRevision()
      entry.reading = asked
      // Loaded at the read, keeping the profile store off the chat host's boot path.
      void import('../../endpoint-profiles/endpoint-profile-launch-env')
        .then(({ chatHoldsProfileClosedToAutomations }) =>
          chatHoldsProfileClosedToAutomations(sessionId)
        )
        .catch(() => true)
        .then((closed) => {
          if (entry.reading === asked && endpointProfilesRevision() === asked) {
            entry.verdict = { closed, revision: asked }
          }
          if (entry.reading === asked) {
            entry.reading = undefined
          }
        })
    }
    throw new QueuedMessageAdmissionUnavailableError(
      new Error('Checking endpoint profile access for an automation prompt')
    )
  }
  waiting.delete(key)
  if (verdict.closed) {
    withdrawnForClosedProfile.add(messageId)
    throw new QueuedMessageWithdrawnError(
      messageId,
      'This chat runs on an endpoint profile that no longer allows automations, so Orca withdrew the queued automation prompt.'
    )
  }
}

/** Whether the guard withdrew this prompt, read once by the run's observation. */
export function takeAutomationPromptWithdrawnForClosedProfile(messageId: string): boolean {
  return withdrawnForClosedProfile.delete(messageId)
}
