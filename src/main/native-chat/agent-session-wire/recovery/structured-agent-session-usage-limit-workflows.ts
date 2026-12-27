import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { isNativeChatUsageLimitContinue } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { JournalSqlReads } from '../../agent-session-journal/journal-sql-reads-types'

/** What a usage-limit continue adds for each workflow the limit cut short. In a chat, Claude ends the
 *  run and reports it as completed, so "continue" alone leaves the rest of its agents undone. */
export async function usageLimitedWorkflowNotes(
  reads: Pick<JournalSqlReads, 'usageLimitedWorkflows'>,
  body: AgentJournalMessageItem
): Promise<string[]> {
  if (!isNativeChatUsageLimitContinue(body)) {
    return []
  }
  return (await reads.usageLimitedWorkflows()).map(({ label, agents, resume }) => {
    const count = agents === 1 ? '1 agent' : `${agents} agents`
    const how = resume ? ` Use ${resume} with the original args, if any.` : ''
    return `[Orca: the usage limit stopped ${count} in workflow ${JSON.stringify(label)}, even if its notice says it completed. If the work is still needed, resume that run to reuse cached results.${how}]`
  })
}
