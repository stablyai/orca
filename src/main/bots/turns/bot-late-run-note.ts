import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { isPromptCommand } from '#shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { SCHEDULED_START_WINDOW_MS } from '#shared/automations/scheduling/automation-schedule-spread'

/** Tells a timed run that waited in its chat (the agent was busy, or Orca restarted) what time it is:
 *  its text was written for the time it was due. A slash command goes unchanged. */
export function botLateRunNote(message: AgentJournalMessageItem | undefined): string | null {
  const now = Date.now()
  const run = message?.automationRun
  // A Rerun has a due time too, but its text already says which time to read it from.
  const due = run?.trigger === 'scheduled' ? run.scheduledFor : undefined
  if (
    !message ||
    due === undefined ||
    now - due <= SCHEDULED_START_WINDOW_MS ||
    isPromptCommand(message)
  ) {
    return null
  }
  return `[Orca: it is now ${new Date(now).toISOString()}. This message was due at ${new Date(due).toISOString()}. Check whether it still applies before you act on it.]`
}
