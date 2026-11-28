import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type { ClaudeSession } from '../claude-structured-session-state'

/** An acquisition started for a send withholds its first Approve for me warning until a send is
 *  admitted on this exact child, or that opening send is settled unsent, so the warning lands
 *  below the prompt it explains. Memory only; one per acquisition. */
export type ClaudeOpeningNoticeHold = {
  readonly startedFor: string
  readonly fence: number
  readonly acquisitionGeneration: string
  /** The scope the first withheld warning would have posted with. */
  scope?: AgentJournalTurnScope
  /** Released while a temporary host cut held: the cut's lift releases it once. */
  owed?: true
}

export function holdClaudeOpeningNotice(
  session: ClaudeSession,
  startedFor: string | undefined
): void {
  session.openingNotice =
    startedFor === undefined
      ? undefined
      : {
          startedFor,
          fence: session.fence,
          acquisitionGeneration: session.acquisitionGeneration
        }
}

/** Whether the hold withholds this otherwise-eligible warning; the first one keeps its scope. */
export function withholdClaudeOpeningNotice(
  session: ClaudeSession,
  scope: (() => AgentJournalTurnScope) | undefined
): boolean {
  const hold = session.openingNotice
  if (!hold) {
    return false
  }
  hold.scope ??= scope?.()
  return true
}
