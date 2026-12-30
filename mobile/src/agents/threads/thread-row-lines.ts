import type { AgentListSection } from '../agent-list-model'
import type { AgentListRow } from '../agent-list-rows'
import { simpleSessionLines } from '../MobileAgentSimpleRowContent'

export type ThreadRowLines = Readonly<{
  title: string
  /** The workspace, or what a bot was last asked. */
  under: string | null
  /** Its relay host, and its computer when the list names computers. */
  host: string | null
}>

/** A thread's own title over where it runs. Its project, or bot, stands above both. */
export function threadRowLines(
  row: AgentListRow,
  footer: AgentListSection['footer'],
  computer: string | null
): ThreadRowLines {
  const { bot, repo, executionHost } = row.entry
  const host = [executionHost?.label, computer].filter(Boolean).join(' · ') || null
  if (bot) {
    const { chatTitle, detail, title } = simpleSessionLines(row, 'workspace', null)
    // Every bot's Home is named alike, so it goes by its last request.
    return chatTitle
      ? { title, under: detail, host }
      : { title: detail ?? title, under: null, host }
  }
  // Its heading names the workspace; a folder's own goes by the project's name.
  const workspace = footer === 'agent' ? '' : row.entry.workspaceName.trim()
  const under = workspace && workspace !== repo && workspace !== row.title ? workspace : null
  return { title: row.title, under, host }
}
