import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { isNativeChatUsageLimitContinue } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { JournalSqlReads } from '../../agent-session-journal/journal-sql-reads-types'

/** The CLI's own words for resuming a run, in its answer to the call that launched it. */
const RESUME_CALL = /Workflow\(\{scriptPath: "[^"\n]+", resumeFromRunId: "[^"\n]+"\}\)/

/** What a usage-limit continue adds for each workflow the limit cut short. In a chat, Claude ends the
 *  run and reports it as completed, so "continue" alone leaves the rest of its agents undone. */
export async function usageLimitedWorkflowNotes(
  reads: Pick<JournalSqlReads, 'usageLimitedWorkflows'>,
  body: AgentJournalMessageItem
): Promise<string[]> {
  if (!isNativeChatUsageLimitContinue(body)) {
    return []
  }
  return (await reads.usageLimitedWorkflows()).map(({ label, agents, launched }) => {
    const call = launched && RESUME_CALL.exec(launched)?.[0]
    return `[Orca: the usage limit also stopped ${agents === 1 ? '1 agent' : `${agents} agents`} of the workflow "${label}", even if its notice says it completed. If its work is still needed, resume that run instead of starting it over, so the agents that finished do not run again${call ? `: ${call}, with the same args if it had any` : ''}.]`
  })
}
