import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import type { AutomationGitHubPullRequestIdentity } from '../../shared/automations/history/automation-run'

// Only live connector delivery can attest this. Do not persist it as part of the event: event
// history is visible in run JSON, may be folded or replayed, and is not authority to select a chat.
const openedPullRequests = new WeakMap<AutomationRunEvent, AutomationGitHubPullRequestIdentity>()

export function recordOpenedPullRequest(
  event: AutomationRunEvent,
  identity: AutomationGitHubPullRequestIdentity
): void {
  openedPullRequests.set(event, identity)
}

export function takeOpenedPullRequest(event: AutomationRunEvent | undefined) {
  if (!event) {
    return undefined
  }
  const identity = openedPullRequests.get(event)
  openedPullRequests.delete(event)
  return identity
}
