import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import type { AutomationPrecheckEnv } from './precheck-runner'

const GITHUB_REPO_PREFIX = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?:#\d+)?$/

function githubRepo(event: AutomationRunEvent): string {
  if (event.source !== 'github') {
    return ''
  }
  for (const ref of [event.subject, event.place]) {
    const match = ref ? GITHUB_REPO_PREFIX.exec(ref) : null
    if (match) {
      return match[1]
    }
  }
  return ''
}

/** What a precheck can read about the event that started the run; absent fields are empty strings. */
export function automationEventPrecheckEnv(event: AutomationRunEvent): AutomationPrecheckEnv {
  return {
    ORCA_EVENT_SOURCE: event.source,
    ORCA_EVENT_KIND: event.event,
    ORCA_EVENT_KEY: event.key,
    ORCA_EVENT_SUBJECT: event.subject ?? '',
    ORCA_EVENT_PLACE: event.place ?? '',
    ORCA_EVENT_REPO: githubRepo(event),
    ORCA_EVENT_URL: event.url ?? '',
    ORCA_EVENT_TEXT: event.text ?? '',
    ORCA_EVENT_ACTOR: event.actor ?? '',
    ORCA_EVENT_OCCURRED_AT: new Date(event.occurredAt).toISOString(),
    ORCA_EVENT_JSON: JSON.stringify(event)
  }
}
