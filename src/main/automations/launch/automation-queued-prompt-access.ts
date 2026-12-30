import {
  QueuedMessageAdmissionUnavailableError,
  QueuedMessageWithdrawnError
} from '../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
import { endpointProfilesRevision } from '../../endpoint-profiles/endpoint-profiles-revision'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { automationRunOperationId } from './automation-run-operation'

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

type PromptRun = Pick<AutomationRun, 'id' | 'createdAt'>

/** Whether a queued card is a run's reuse prompt, read from saved run history so a restart, a failed
 *  submission or a refused Send cannot lose it. A card id leads with its run's creation time. */
function isAutomationReusePrompt(runs: readonly PromptRun[], messageId: string): boolean {
  return runs.some(
    (run) =>
      messageId.startsWith(`${run.createdAt}-`) &&
      automationRunOperationId(run, 'reuse-send') === messageId
  )
}

/** Claim-time guard, asked at every claim of an automation's card. The profile is read asynchronously,
 *  so a claim waits for that read and its retry uses it once; a closed profile withdraws the card.
 *  Other cards always pass. `runs` throws while saved history is unreadable, which holds every card. */
export function assertQueuedAutomationPromptAllowed(
  sessionId: string,
  messageId: string,
  runs: () => readonly PromptRun[]
): void {
  const key = waitingKey(sessionId, messageId)
  let entry = waiting.get(key)
  if (!entry) {
    let known: readonly PromptRun[]
    try {
      known = runs()
    } catch (error) {
      throw new QueuedMessageAdmissionUnavailableError(error)
    }
    if (!isAutomationReusePrompt(known, messageId)) {
      return
    }
    entry = {}
    waiting.set(key, entry)
  }
  const claimed = entry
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
          if (claimed.reading === asked && endpointProfilesRevision() === asked) {
            claimed.verdict = { closed, revision: asked }
          }
          if (claimed.reading === asked) {
            claimed.reading = undefined
          }
        })
    }
    throw new QueuedMessageAdmissionUnavailableError(
      new Error('Checking endpoint profile access for an automation prompt')
    )
  }
  // Dropped only as a cache: the next claim of this card finds it in run history and asks again.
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
